import { Prisma } from '@prisma/client';
import { prisma } from '../../config/db';

const ENTITY_TARGET_TYPES: Record<string, string> = {
  booking: 'Booking',
  cafeteria: 'Order',
  pharmacy: 'MedicineOrder',
  emergency: 'Emergency',
  consultation: 'Consultation',
};

export class HistoryService {
  async list(userId: string, opts: { skip: number; take: number; entity?: string; entityId?: string; from?: string; to?: string }) {
    const [bookingIds, orderIds, medicineOrderIds, emergencyIds, consultationIds] = await Promise.all([
      prisma.booking.findMany({ where: { userId }, select: { id: true } }),
      prisma.order.findMany({ where: { userId }, select: { id: true } }),
      prisma.medicineOrder.findMany({ where: { userId }, select: { id: true } }),
      prisma.emergency.findMany({ where: { userId }, select: { id: true } }),
      prisma.consultation.findMany({ where: { userId }, select: { id: true } }),
    ]);

    const ownedIds = [
      ...bookingIds.map(item => item.id),
      ...orderIds.map(item => item.id),
      ...medicineOrderIds.map(item => item.id),
      ...emergencyIds.map(item => item.id),
      ...consultationIds.map(item => item.id),
    ];
    const requestedTargetType = opts.entity ? ENTITY_TARGET_TYPES[opts.entity.toLowerCase()] : undefined;
    const targetId = opts.entityId || undefined;

    const where: Prisma.AuditLogWhereInput = {
      AND: [
        { OR: [{ actorId: userId }, { targetId: { in: ownedIds.length ? ownedIds : ['__none__'] } }] },
        requestedTargetType ? { targetType: requestedTargetType } : {},
        targetId ? { targetId } : {},
        opts.from || opts.to
          ? { createdAt: { gte: opts.from ? new Date(opts.from) : undefined, lte: opts.to ? new Date(opts.to) : undefined } }
          : {},
      ],
    };

    const [entries, total] = await prisma.$transaction([
      prisma.auditLog.findMany({
        where,
        select: { id: true, action: true, targetType: true, targetId: true, metadata: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
        skip: opts.skip,
        take: opts.take,
      }),
      prisma.auditLog.count({ where }),
    ]);

    return { entries, total };
  }
}

export const historyService = new HistoryService();
