export type Role =
  | 'STUDENT'
  | 'FACULTY'
  | 'CAFETERIA_STAFF'
  | 'MEDICAL_STAFF'
  | 'AMBULANCE_RESPONDER'
  | 'ADMIN';

export interface User {
  id: string;
  name: string;
  email: string;
  role: Role;
  phone?: string;
  isActive: boolean;
  emailVerifiedAt?: string;
  verificationRequired?: boolean;
  createdAt: string;
}

export interface AuditLog {
  id: string;
  action: string;
  targetType: string;
  targetId?: string | null;
  metadata?: Record<string, unknown> | null;
  createdAt: string;
  actor: Pick<User, 'id' | 'name' | 'email' | 'role'>;
}

export interface Notification {
  id: string;
  type: 'EMERGENCY' | 'BOOKING' | 'ORDER' | 'MEDICINE_ORDER' | 'CONSULTATION' | 'SYSTEM';
  title: string;
  body: string;
  read: boolean;
  data?: Record<string, unknown> | null;
  createdAt: string;
}

export interface Building {
  id: string;
  name: string;
  code: string;
  latitude: number;
  longitude: number;
  floorCount: number;
  rooms?: Room[];
}

export interface Room {
  id: string;
  buildingId: string;
  roomNumber: string;
  floor: number;
  capacity: number;
  hasAC: boolean;
  hasProjector: boolean;
  isOccupied: boolean;
  building?: Building;
}

export type BookingStatus = 'PENDING' | 'CONFIRMED' | 'CANCELLED' | 'COMPLETED';

export interface Booking {
  id: string;
  roomId: string;
  userId: string;
  startTime: string;
  endTime: string;
  purpose?: string;
  status: BookingStatus;
  room?: Room;
  user?: User;
}

export type RoomCalendarSlotStatus = 'FREE' | 'BOOKED' | 'CLASS_SCHEDULED' | 'PAST';
export interface RoomCalendarSlot {
  startMinute: number;
  endMinute: number;
  label: string;
  status: RoomCalendarSlotStatus;
  booking: { id: string; status: BookingStatus } | null;
}
export interface RoomCalendar {
  date: string;
  timezone: string;
  slots: Array<{ startMinute: number; endMinute: number; label: string }>;
  rooms: Array<Room & { slots: RoomCalendarSlot[] }>;
}

export interface ClassSchedule {
  id: string;
  roomId: string;
  dayOfWeek: number;
  startMinute: number;
  endMinute: number;
  courseName?: string;
  room?: Room;
}

export type EmergencyStatus =
  | 'REPORTED'
  | 'ASSIGNED'
  | 'ON_THE_WAY'
  | 'ARRIVED'
  | 'HANDLED'
  | 'CANCELLED';

export type EmergencyTag = 'FAINTED' | 'INJURY' | 'ALLERGIC_REACTION' | 'OTHER';

export interface Emergency {
  id: string;
  userId: string;
  latitude: number;
  longitude: number;
  buildingId?: string;
  tag: EmergencyTag;
  description?: string;
  status: EmergencyStatus;
  responderId?: string;
  acknowledgedAt?: string;
  locationDetail?: string;
  escalatedAt?: string;
  reportedAt: string;
  resolvedAt?: string;
  user?: User;
  building?: Building;
}

export interface EmergencyLocationPing {
  id: string;
  emergencyId: string;
  latitude: number;
  longitude: number;
  accuracyM?: number;
  recordedAt: string;
}

export interface EmergencyResponder {
  id: string;
  name: string;
  email: string;
  role: Role;
  phone?: string;
}

export type MedicineCategory = 'PAIN_RELIEF' | 'FIRST_AID' | 'COLD_FEVER' | 'PRESCRIPTION_ONLY' | 'GENERAL';

export interface Medicine {
  id: string;
  name: string;
  category: MedicineCategory;
  price: number;
  description?: string;
  stock: number;
  requiresPrescription: boolean;
  imageUrl?: string;
}

export type MedicineOrderStatus = 'PLACED' | 'PREPARING' | 'READY' | 'DELIVERED' | 'CANCELLED';
export type PrescriptionReviewStatus = 'NOT_REQUIRED' | 'PENDING' | 'APPROVED' | 'REJECTED';

export interface MedicineOrder {
  id: string;
  userId: string;
  totalAmount: number;
  status: MedicineOrderStatus;
  pickupOrDelivery: string;
  deliveryAddress?: string;
  prescriptionUrl?: string;
  prescriptionReviewStatus: PrescriptionReviewStatus;
  prescriptionReviewNote?: string;
  prescriptionReviewedAt?: string;
  createdAt: string;
  user?: User;
  items?: Array<{
    id: string;
    quantity: number;
    unitPrice: number;
    medicine: Medicine;
  }>;
}

export interface Consultation {
  id: string;
  userId: string;
  type: 'CHAT' | 'CALLBACK' | 'APPOINTMENT';
  status: 'REQUESTED' | 'SCHEDULED' | 'COMPLETED' | 'CANCELLED';
  slotTime?: string;
  note?: string;
  assignedTo?: string;
  createdAt: string;
  user?: User;
}

export type MenuCategory = 'BREAKFAST' | 'LUNCH' | 'SNACKS' | 'BEVERAGES' | 'DESSERTS' | 'SPECIAL';

export interface MenuItem {
  id: string;
  name: string;
  description?: string;
  price: number;
  category: MenuCategory;
  isVeg: boolean;
  spiceLevel: number;
  rating: number;
  isAvailable: boolean;
  /** True for dishes removed from the menu (only listed for staff, who can restore them). */
  isArchived?: boolean;
  imageUrl?: string;
  galleryUrls?: string[];
  servingSize?: string;
  /** Portions left today; absent when stock isn't tracked. */
  stock?: number | null;
  reviewCount?: number;
  calories?: number;
  proteinG?: number;
  carbsG?: number;
  fatG?: number;
  fiberG?: number;
  sugarG?: number;
  sodiumMg?: number;
  ingredients?: string[];
  allergens?: string[];
}

export type OrderType = 'PICKUP' | 'DINE_IN';
export type OrderStatus = 'PLACED' | 'ACCEPTED' | 'PREPARING' | 'READY' | 'COLLECTED' | 'CANCELLED';

export interface OrderItem {
  id: string;
  orderId: string;
  menuItemId: string;
  quantity: number;
  unitPrice: number;
  menuItem?: MenuItem;
}

export interface Order {
  id: string;
  userId: string;
  orderType: OrderType;
  tableNumber?: string;
  orderToken: string;
  status: OrderStatus;
  pickupTime?: string;
  totalAmount: number;
  note?: string;
  createdAt: string;
  user?: User;
  orderItems?: OrderItem[];
}

export interface Offer {
  id: string;
  title: string;
  description?: string;
  code: string;
  discountPercent: number;
  isBanner: boolean;
  imageUrl?: string;
}

export interface ApiResponse<T = any> {
  success: boolean;
  message?: string;
  data: T;
}

export interface HistoryEntry {
  id: string;
  action: string;
  targetType: string;
  targetId: string;
  metadata?: Record<string, unknown> | null;
  createdAt: string;
}

export interface CafeteriaStats {
  today: {
    orders: number;
    revenue: number;
    avgFulfilmentMinutes: number | null;
    byStatus: Partial<Record<OrderStatus, number>>;
  };
  trend: { date: string; orders: number; revenue: number }[];
  topItems: { id: string; name: string; quantity: number }[];
  lowStock: { id: string; name: string; stock: number }[];
}

export interface CampusAnalytics {
  range: { from: string; to: string; days: number };
  summary: {
    emergencies: number;
    bookings: number;
    bookingHours: number;
    cafeteriaOrders: number;
    cafeteriaRevenue: number;
    acknowledgementRate: number | null;
    averageAcknowledgementMinutes: number | null;
  };
  trend: Array<{
    date: string;
    emergencies: number;
    acknowledgedEmergencies: number;
    bookings: number;
    bookingHours: number;
    cafeteriaOrders: number;
    cafeteriaRevenue: number;
  }>;
}

export interface MenuReview {
  id: string;
  rating: number;
  comment?: string | null;
  createdAt: string;
  user: { id: string; name: string };
}

export interface CampusSettings {
  securityPhone: string;
  medicalCenterPhone: string;
  medicalCenterLocation: string;
  /** HH:MM, or empty for no set hours (both must be set for hours to apply). */
  cafeteriaOpensAt: string;
  cafeteriaClosesAt: string;
  buildingMatchRadiusMeters: number;
  maxBookingDaysAhead: number;
}
