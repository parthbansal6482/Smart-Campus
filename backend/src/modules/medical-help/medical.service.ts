import { EmergencyStatus, EmergencyTag, MedicineCategory, MedicineOrderStatus, ConsultationType, ConsultationStatus, Role } from '@prisma/client';
import { prisma } from '../../config/db';
import { config } from '../../config';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError, TooManyRequestsError } from '../../utils/errors';
import { calculateDistanceMeters } from '../../utils/geo';
import { notifyRoles, notifyUser } from '../../services/notification.service';
import { recordAudit } from '../../utils/audit';
import { settingsService } from '../settings/settings.service';
import { MEDICAL_ROLES, PHARMACY_ROLES, publishChange } from '../../sockets/liveSync';
import { getSocketIO } from '../../sockets/socket.server';
import { PingThrottle } from '../../utils/pingThrottle';

// A double-tap or a flaky connection retry shouldn't create two separate
// incidents for the same emergency — if this user already has an active
// alert reported in the last minute, we treat a new trigger as the same one.
const DEDUPE_WINDOW_MS = 60_000;

const emergencyInclude = {
  user: { select: { id: true, name: true, phone: true, email: true } },
  building: true,
} as const;

const ACTIVE_EMERGENCY_STATUSES: EmergencyStatus[] = [
  EmergencyStatus.REPORTED,
  EmergencyStatus.ASSIGNED,
  EmergencyStatus.ON_THE_WAY,
  EmergencyStatus.ARRIVED,
];

// One GPS ping per second per incident is plenty for live tracking.
const locationPingThrottle = new PingThrottle(1_000);
/** Most pings kept per incident; older ones are pruned as new ones arrive. */
const MAX_TRAIL_PINGS = 2_000;

const RESPONDER_ROLES: Role[] = [Role.MEDICAL_STAFF, Role.AMBULANCE_RESPONDER, Role.ADMIN];

const ALLOWED_TRANSITIONS: Record<EmergencyStatus, EmergencyStatus[]> = {
  REPORTED: [EmergencyStatus.ASSIGNED, EmergencyStatus.CANCELLED],
  ASSIGNED: [EmergencyStatus.ON_THE_WAY, EmergencyStatus.CANCELLED],
  ON_THE_WAY: [EmergencyStatus.ARRIVED, EmergencyStatus.CANCELLED],
  ARRIVED: [EmergencyStatus.HANDLED, EmergencyStatus.CANCELLED],
  HANDLED: [],
  CANCELLED: [],
};

export class MedicalService {
  // --- EMERGENCY TRACK ---
  async getActiveEmergencies() {
    return prisma.emergency.findMany({
      where: { status: { in: ACTIVE_EMERGENCY_STATUSES } },
      include: emergencyInclude,
      orderBy: { reportedAt: 'desc' },
    });
  }

  async getEmergencyResponders() {
    return prisma.user.findMany({
      where: { isActive: true, role: { in: RESPONDER_ROLES } },
      select: { id: true, name: true, email: true, phone: true, role: true },
      orderBy: [{ role: 'asc' }, { name: 'asc' }],
    });
  }

  async escalateEmergency(id: string, actor: { userId: string; role: Role }) {
    const emergency = await prisma.emergency.findUnique({ where: { id }, include: emergencyInclude });
    if (!emergency) throw new NotFoundError('Emergency incident not found');
    if (!RESPONDER_ROLES.includes(actor.role)) throw new ForbiddenError('Only medical staff or responders can escalate an incident');
    if (!ACTIVE_EMERGENCY_STATUSES.includes(emergency.status)) throw new ConflictError('Only active incidents can be escalated');
    if (emergency.escalatedAt) return emergency;

    const escalated = await prisma.emergency.update({ where: { id }, data: { escalatedAt: new Date() }, include: emergencyInclude });
    await notifyRoles([Role.MEDICAL_STAFF, Role.AMBULANCE_RESPONDER, Role.ADMIN], {
      type: 'EMERGENCY',
      title: 'Emergency escalation required',
      body: `${emergency.user.name} needs additional response${emergency.building ? ` near ${emergency.building.name}` : ''}`,
      data: { emergencyId: id, escalated: true },
    });
    await recordAudit({ actorId: actor.userId, action: 'emergency.escalate', targetType: 'Emergency', targetId: id, metadata: { status: emergency.status } });
    publishChange('emergencies', { users: [emergency.userId], roles: MEDICAL_ROLES }, 'updated', [id]);
    return escalated;
  }

  async getAllEmergencies(params: { userId?: string; skip: number; take: number }) {
    const where = params.userId ? { userId: params.userId } : undefined;
    const [emergencies, total] = await prisma.$transaction([
      prisma.emergency.findMany({ where, include: emergencyInclude, orderBy: { reportedAt: 'desc' }, skip: params.skip, take: params.take }),
      prisma.emergency.count({ where }),
    ]);
    return { emergencies, total };
  }

  async triggerEmergency(
    userId: string,
    data: { latitude: number; longitude: number; buildingId?: string; locationDetail?: string; tag?: EmergencyTag; description?: string }
  ) {
    const recentDuplicate = await prisma.emergency.findFirst({
      where: {
        userId,
        status: { in: ACTIVE_EMERGENCY_STATUSES },
        reportedAt: { gte: new Date(Date.now() - DEDUPE_WINDOW_MS) },
      },
      include: emergencyInclude,
      orderBy: { reportedAt: 'desc' },
    });
    if (recentDuplicate) {
      return recentDuplicate;
    }

    let resolvedBuildingId = data.buildingId;

    if (!resolvedBuildingId) {
      const buildings = await prisma.building.findMany();
      let nearest: (typeof buildings)[number] | null = null;
      let minDistance = Infinity;

      for (const b of buildings) {
        const dist = calculateDistanceMeters(data.latitude, data.longitude, b.latitude, b.longitude);
        if (dist < minDistance) {
          minDistance = dist;
          nearest = b;
        }
      }

      // Only auto-attach a building if the report is plausibly inside it —
      // otherwise leave it unmatched rather than pointing responders at the
      // wrong building.
      if (nearest && minDistance <= (await settingsService.getAll()).buildingMatchRadiusMeters) {
        resolvedBuildingId = nearest.id;
      }
    }

    const emergency = await prisma.emergency.create({
      data: {
        userId,
        latitude: data.latitude,
        longitude: data.longitude,
        buildingId: resolvedBuildingId,
        locationDetail: data.locationDetail,
        tag: data.tag || EmergencyTag.OTHER,
        description: data.description,
        status: EmergencyStatus.REPORTED,
      },
      include: emergencyInclude,
    });

    await notifyRoles([Role.MEDICAL_STAFF, Role.AMBULANCE_RESPONDER, Role.ADMIN], {
      type: 'EMERGENCY',
      title: 'New emergency reported',
      body: `${emergency.user.name} needs help${emergency.building ? ` near ${emergency.building.name}` : ''}`,
      data: { emergencyId: emergency.id },
    });

    await recordAudit({ actorId: userId, action: 'emergency.trigger', targetType: 'Emergency', targetId: emergency.id });
    publishChange('emergencies', { users: [userId], roles: MEDICAL_ROLES }, 'created', [emergency.id]);

    return emergency;
  }

  async updateEmergencyStatus(id: string, status: EmergencyStatus, responderId: string | undefined, actor: { userId: string; role: Role }) {
    const emergency = await prisma.emergency.findUnique({ where: { id } });
    if (!emergency) throw new NotFoundError('Emergency incident not found');

    const isReporter = emergency.userId === actor.userId;
    const isResponder = RESPONDER_ROLES.includes(actor.role);

    if (status === EmergencyStatus.CANCELLED) {
      if (!isReporter && !isResponder) {
        throw new ForbiddenError('You cannot cancel this incident');
      }
    } else if (!isResponder) {
      throw new ForbiddenError('Only medical staff or responders can update this status');
    }

    const allowedNext = ALLOWED_TRANSITIONS[emergency.status];
    if (!allowedNext.includes(status)) {
      throw new ConflictError(`Cannot move an emergency from ${emergency.status} to ${status}`);
    }

    if (responderId) {
      const responder = await prisma.user.findFirst({
        where: { id: responderId, isActive: true, role: { in: RESPONDER_ROLES } },
        select: { id: true },
      });
      if (!responder) throw new BadRequestError('Selected responder is not active or does not have a medical role');
    }

    const updated = await prisma.emergency.update({
      where: { id },
      data: {
        status,
        responderId: responderId || (isResponder ? actor.userId : emergency.responderId),
        acknowledgedAt: emergency.acknowledgedAt ?? (status === EmergencyStatus.ASSIGNED ? new Date() : undefined),
        resolvedAt: status === EmergencyStatus.HANDLED || status === EmergencyStatus.CANCELLED ? new Date() : null,
      },
      include: emergencyInclude,
    });

    await notifyUser({
      userId: emergency.userId,
      type: 'EMERGENCY',
      title: 'Update on your emergency alert',
      body: `Status: ${status.replace(/_/g, ' ').toLowerCase()}`,
      data: { emergencyId: id, status },
    });

    await recordAudit({
      actorId: actor.userId,
      action: 'emergency.status_change',
      targetType: 'Emergency',
      targetId: id,
      metadata: { from: emergency.status, to: status },
    });

    publishChange('emergencies', { users: [emergency.userId], roles: MEDICAL_ROLES }, 'updated', [id]);

    return updated;
  }

  // --- EMERGENCY LOCATION TRACKING ---
  async recordLocationPing(
    emergencyId: string,
    userId: string,
    fix: { latitude: number; longitude: number; accuracyM?: number; clientId?: string }
  ) {
    const emergency = await prisma.emergency.findUnique({ where: { id: emergencyId } });
    if (!emergency) throw new NotFoundError('Emergency incident not found');
    if (emergency.userId !== userId) throw new ForbiddenError('Only the reporter can share location for this incident');
    if (!ACTIVE_EMERGENCY_STATUSES.includes(emergency.status)) {
      locationPingThrottle.release(emergencyId);
      throw new ConflictError('This incident is no longer active');
    }
    if (!locationPingThrottle.tryAcquire(emergencyId)) {
      throw new TooManyRequestsError('Location updates are limited to one per second');
    }

    if (fix.clientId) {
      const existing = await prisma.emergencyLocationPing.findUnique({ where: { clientId: fix.clientId } });
      if (existing) {
        locationPingThrottle.release(emergencyId);
        return existing;
      }
    }

    const [ping] = await prisma.$transaction([
      prisma.emergencyLocationPing.create({ data: { emergencyId, ...fix } }),
      // Keep the incident itself pointed at the latest fix so list views,
      // notification copy and map links stay useful between trail refreshes.
      prisma.emergency.update({
        where: { id: emergencyId },
        data: { latitude: fix.latitude, longitude: fix.longitude },
      }),
    ]);
    await this.pruneLocationTrail(emergencyId);

    // Live-update anyone watching this incident (responders, the reporter).
    try {
      getSocketIO().to(`emergency-${emergencyId}`).emit('emergency:reporter_location_updated', ping);
    } catch {
      // Socket server not running (e.g. in tests) — the ping is still stored.
    }
    publishChange('emergencies', { users: [emergency.userId], roles: MEDICAL_ROLES }, 'updated', [emergencyId]);

    return ping;
  }

  private async pruneLocationTrail(emergencyId: string) {
    const oldestKept = await prisma.emergencyLocationPing.findFirst({
      where: { emergencyId },
      orderBy: { recordedAt: 'desc' },
      skip: MAX_TRAIL_PINGS,
      select: { recordedAt: true },
    });
    if (oldestKept) {
      await prisma.emergencyLocationPing.deleteMany({
        where: { emergencyId, recordedAt: { lte: oldestKept.recordedAt } },
      });
    }
  }

  async getLocationTrail(emergencyId: string, actor: { userId: string; role: Role }, limit = 100) {
    const emergency = await prisma.emergency.findUnique({ where: { id: emergencyId }, select: { userId: true } });
    if (!emergency) throw new NotFoundError('Emergency incident not found');
    if (emergency.userId !== actor.userId && !RESPONDER_ROLES.includes(actor.role)) {
      throw new ForbiddenError('You cannot view this incident');
    }

    const pings = await prisma.emergencyLocationPing.findMany({
      where: { emergencyId },
      orderBy: { recordedAt: 'desc' },
      take: limit,
    });
    return pings.reverse();
  }

  // --- MEDICINE STORE TRACK ---
  async getMedicines(category?: MedicineCategory, search?: string) {
    return prisma.medicine.findMany({
      where: {
        isArchived: false,
        category: category || undefined,
        name: search ? { contains: search, mode: 'insensitive' } : undefined,
      },
      orderBy: { name: 'asc' },
    });
  }

  async createMedicine(data: {
    name: string;
    category: MedicineCategory;
    price: number;
    description?: string;
    stock: number;
    requiresPrescription: boolean;
    imageUrl?: string;
  }) {
    const medicine = await prisma.medicine.create({ data });
    publishChange('medicines', { all: true }, 'created', [medicine.id]);
    return medicine;
  }

  async updateMedicine(
    id: string,
    data: Partial<{
      name: string;
      category: MedicineCategory;
      price: number;
      description: string;
      stock: number;
      requiresPrescription: boolean;
      imageUrl: string;
      isArchived: boolean;
    }>
  ) {
    const medicine = await prisma.medicine.findUnique({ where: { id } });
    if (!medicine) throw new NotFoundError('Medicine not found');
    const updated = await prisma.medicine.update({ where: { id }, data });
    publishChange('medicines', { all: true }, 'updated', [id]);
    return updated;
  }

  /** Archives rather than deletes, so historical order line items keep referring to a real record. */
  async archiveMedicine(id: string) {
    const medicine = await prisma.medicine.findUnique({ where: { id } });
    if (!medicine) throw new NotFoundError('Medicine not found');
    const archived = await prisma.medicine.update({ where: { id }, data: { isArchived: true } });
    publishChange('medicines', { all: true }, 'deleted', [id]);
    return archived;
  }

  async getMedicineOrders(params: { userId?: string; skip: number; take: number }) {
    const where = params.userId ? { userId: params.userId } : undefined;
    const [orders, total] = await prisma.$transaction([
      prisma.medicineOrder.findMany({
        where,
        include: { user: { select: { id: true, name: true, phone: true, email: true } }, items: { include: { medicine: true } } },
        orderBy: { createdAt: 'desc' },
        skip: params.skip,
        take: params.take,
      }),
      prisma.medicineOrder.count({ where }),
    ]);
    return { orders, total };
  }

  async createMedicineOrder(
    userId: string,
    data: { pickupOrDelivery: string; deliveryAddress?: string; prescriptionUrl?: string; items: Array<{ medicineId: string; quantity: number }> }
  ) {
    const medIds = Array.from(new Set(data.items.map(i => i.medicineId)));
    const quantityByMedicine = new Map<string, number>();
    for (const item of data.items) {
      quantityByMedicine.set(item.medicineId, (quantityByMedicine.get(item.medicineId) ?? 0) + item.quantity);
    }

    const dbMeds = await prisma.medicine.findMany({ where: { id: { in: medIds } } });
    if (dbMeds.length !== medIds.length) {
      throw new BadRequestError('One or more selected medicines do not exist');
    }

    const needsPrescription = dbMeds.some(m => m.requiresPrescription);
    if (needsPrescription && !data.prescriptionUrl) {
      throw new BadRequestError('A prescription upload is required for one or more items in this order');
    }

    let totalAmount = 0;
    const orderItemsData: Array<{ medicineId: string; quantity: number; unitPrice: number }> = [];
    for (const med of dbMeds) {
      const quantity = quantityByMedicine.get(med.id)!;
      totalAmount += med.price * quantity;
      orderItemsData.push({ medicineId: med.id, quantity, unitPrice: med.price });
    }

    // Decrementing stock with a conditional WHERE (rather than read-then-write)
    // means two concurrent orders for the last unit can't both succeed — the
    // second `updateMany` simply matches zero rows and the transaction aborts.
    const order = await prisma.$transaction(async tx => {
      for (const item of orderItemsData) {
        const result = await tx.medicine.updateMany({
          where: { id: item.medicineId, stock: { gte: item.quantity } },
          data: { stock: { decrement: item.quantity } },
        });
        if (result.count === 0) {
          const med = dbMeds.find(m => m.id === item.medicineId);
          throw new ConflictError(`${med?.name ?? 'A medicine'} no longer has enough stock for this order`);
        }
      }

      return tx.medicineOrder.create({
        data: {
          userId,
          totalAmount,
          pickupOrDelivery: data.pickupOrDelivery,
          deliveryAddress: data.deliveryAddress,
          prescriptionUrl: data.prescriptionUrl,
          status: MedicineOrderStatus.PLACED,
          items: { create: orderItemsData },
        },
        include: { user: { select: { id: true, name: true, phone: true } }, items: { include: { medicine: true } } },
      });
    });

    await notifyRoles([Role.MEDICAL_STAFF, Role.ADMIN], {
      type: 'MEDICINE_ORDER',
      title: 'New pharmacy order',
      body: `Order #${order.orderNumber} placed`,
      data: { medicineOrderId: order.id },
    });
    publishChange('medicineOrders', { users: [userId], roles: PHARMACY_ROLES }, 'created', [order.id]);
    // Placing the order reserved stock, which everyone browsing the pharmacy sees.
    publishChange('medicines', { all: true }, 'updated', orderItemsData.map(i => i.medicineId));

    await recordAudit({
      actorId: userId,
      action: 'medicine_order.create',
      targetType: 'MedicineOrder',
      targetId: order.id,
      metadata: { orderNumber: order.orderNumber, status: order.status },
    });

    return order;
  }

  async updateMedicineOrderStatus(id: string, status: MedicineOrderStatus, actor: { userId: string; role: Role }) {
    const existing = await prisma.medicineOrder.findUnique({ where: { id }, include: { items: true } });
    if (!existing) throw new NotFoundError('Medicine order not found');

    const isOwner = existing.userId === actor.userId;
    const isStaff = actor.role === Role.MEDICAL_STAFF || actor.role === Role.ADMIN;

    // Mirrors the cafeteria order pattern: a student can cancel their own
    // order only while it's still just PLACED (nothing's been prepared
    // yet); any other change, or a later-stage cancellation, is staff-only.
    if (existing.status === MedicineOrderStatus.CANCELLED || existing.status === MedicineOrderStatus.DELIVERED) {
      throw new ConflictError(`This order has already been ${existing.status.toLowerCase()} and can no longer be changed`);
    }

    if (status === MedicineOrderStatus.CANCELLED) {
      if (!isOwner && !isStaff) throw new ForbiddenError('You cannot cancel this order');
      if (isOwner && !isStaff && existing.status !== MedicineOrderStatus.PLACED) {
        throw new ConflictError('This order is already being prepared and can no longer be cancelled by you — contact the pharmacy');
      }
    } else if (!isStaff) {
      throw new ForbiddenError('Only medical staff can update this status');
    }

    if (status !== MedicineOrderStatus.CANCELLED && existing.prescriptionReviewStatus !== 'NOT_REQUIRED' && existing.prescriptionReviewStatus !== 'APPROVED') {
      throw new ConflictError(`Prescription must be approved before this order can become ${status.toLowerCase()}`);
    }

    const order = await prisma.$transaction(async tx => {
      // Cancelling releases the stock this order had reserved, so it's
      // available again instead of being lost.
      if (status === MedicineOrderStatus.CANCELLED) {
        for (const item of existing.items) {
          await tx.medicine.update({ where: { id: item.medicineId }, data: { stock: { increment: item.quantity } } });
        }
      }

      return tx.medicineOrder.update({
        where: { id },
        data: { status },
        include: { user: true, items: { include: { medicine: true } } },
      });
    });

    await notifyUser({
      userId: order.userId,
      type: 'MEDICINE_ORDER',
      title: 'Pharmacy order update',
      body: `Your order #${order.orderNumber} is now ${status.toLowerCase()}`,
      data: { medicineOrderId: id, status },
    });
    publishChange('medicineOrders', { users: [order.userId], roles: PHARMACY_ROLES }, 'updated', [id]);
    if (status === MedicineOrderStatus.CANCELLED) {
      publishChange('medicines', { all: true }, 'updated', existing.items.map(i => i.medicineId));
    }

    await recordAudit({
      actorId: actor.userId,
      action: 'medicine_order.status_change',
      targetType: 'MedicineOrder',
      targetId: order.id,
      metadata: { from: existing.status, to: order.status },
    });

    return order;
  }

  async reviewPrescription(id: string, status: 'APPROVED' | 'REJECTED', note: string | undefined, reviewerId: string) {
    const existing = await prisma.medicineOrder.findUnique({ where: { id } });
    if (!existing) throw new NotFoundError('Medicine order not found');
    if (!existing.prescriptionUrl) throw new BadRequestError('This order has no prescription attached');
    if (existing.status === MedicineOrderStatus.CANCELLED || existing.status === MedicineOrderStatus.DELIVERED) {
      throw new ConflictError('This order is already closed');
    }

    const updated = await prisma.medicineOrder.update({
      where: { id },
      data: {
        prescriptionReviewStatus: status,
        prescriptionReviewNote: note?.trim() || null,
        prescriptionReviewedAt: new Date(),
        prescriptionReviewedById: reviewerId,
      },
      include: { user: { select: { id: true, name: true, phone: true, email: true } }, items: { include: { medicine: true } } },
    });
    await notifyUser({
      userId: updated.userId,
      type: 'MEDICINE_ORDER',
      title: status === 'APPROVED' ? 'Prescription approved' : 'Prescription needs attention',
      body: status === 'APPROVED' ? `Your order #${updated.orderNumber} can now be prepared` : note?.trim() || `Please contact the pharmacy about order #${updated.orderNumber}`,
      data: { medicineOrderId: id, prescriptionReviewStatus: status },
    });
    await recordAudit({ actorId: reviewerId, action: 'medicine_order.prescription_review', targetType: 'MedicineOrder', targetId: id, metadata: { status, note: note?.trim() || null } });
    publishChange('medicineOrders', { users: [updated.userId], roles: PHARMACY_ROLES }, 'updated', [id]);
    return updated;
  }

  // --- CONSULTATIONS & TALK TO STAFF ---
  async getConsultations(params: { userId?: string; skip: number; take: number }) {
    const where = params.userId ? { userId: params.userId } : undefined;
    const [consultations, total] = await prisma.$transaction([
      prisma.consultation.findMany({
        where,
        include: { user: { select: { id: true, name: true, phone: true, email: true } }, assignedTo: { select: { id: true, name: true } } },
        orderBy: { createdAt: 'desc' },
        skip: params.skip,
        take: params.take,
      }),
      prisma.consultation.count({ where }),
    ]);
    return { consultations, total };
  }

  async requestConsultation(userId: string, data: { type: ConsultationType; slotTime?: string; note?: string }) {
    const consultation = await prisma.consultation.create({
      data: {
        userId,
        type: data.type,
        slotTime: data.slotTime ? new Date(data.slotTime) : undefined,
        note: data.note,
        status: ConsultationStatus.REQUESTED,
      },
      include: { user: { select: { id: true, name: true, phone: true } } },
    });

    await notifyRoles([Role.MEDICAL_STAFF, Role.ADMIN], {
      type: 'CONSULTATION',
      title: 'New consultation request',
      body: `${consultation.user.name} requested a ${data.type.toLowerCase()}`,
      data: { consultationId: consultation.id },
    });
    publishChange('consultations', { users: [userId], roles: PHARMACY_ROLES }, 'created', [consultation.id]);

    return consultation;
  }

  async updateConsultationStatus(id: string, status: ConsultationStatus, assignedToId?: string) {
    const consultation = await prisma.consultation.update({
      where: { id },
      data: { status, assignedToId: assignedToId || undefined },
      include: { user: true },
    });

    await notifyUser({
      userId: consultation.userId,
      type: 'CONSULTATION',
      title: 'Consultation update',
      body: `Your request is now ${status.toLowerCase()}`,
      data: { consultationId: id, status },
    });
    publishChange('consultations', { users: [consultation.userId], roles: PHARMACY_ROLES }, 'updated', [id]);

    return consultation;
  }
}

export const medicalService = new MedicalService();
