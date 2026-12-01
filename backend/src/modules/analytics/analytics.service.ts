import { OrderStatus } from '@prisma/client';
import { prisma } from '../../config/db';

const dayKey = (date: Date) => date.toISOString().slice(0, 10);

export class AnalyticsService {
  async getOverview(days: number) {
    const end = new Date();
    const start = new Date(end);
    start.setUTCHours(0, 0, 0, 0);
    start.setUTCDate(start.getUTCDate() - (days - 1));

    const [emergencies, bookings, orders] = await Promise.all([
      prisma.emergency.findMany({ where: { reportedAt: { gte: start } }, select: { reportedAt: true, acknowledgedAt: true } }),
      prisma.booking.findMany({ where: { createdAt: { gte: start } }, select: { createdAt: true, startTime: true, endTime: true, status: true } }),
      prisma.order.findMany({ where: { createdAt: { gte: start }, status: { not: OrderStatus.CANCELLED } }, select: { createdAt: true, totalAmount: true } }),
    ]);

    const trend = Array.from({ length: days }, (_, index) => {
      const date = new Date(start);
      date.setUTCDate(start.getUTCDate() + index);
      return { date: dayKey(date), emergencies: 0, acknowledgedEmergencies: 0, bookings: 0, bookingHours: 0, cafeteriaOrders: 0, cafeteriaRevenue: 0 };
    });
    const byDay = new Map(trend.map(item => [item.date, item]));

    emergencies.forEach(item => {
      const bucket = byDay.get(dayKey(item.reportedAt));
      if (!bucket) return;
      bucket.emergencies += 1;
      if (item.acknowledgedAt) bucket.acknowledgedEmergencies += 1;
    });
    bookings.forEach(item => {
      const bucket = byDay.get(dayKey(item.createdAt));
      if (bucket && item.status !== 'CANCELLED') {
        bucket.bookings += 1;
        bucket.bookingHours += Math.max(0, item.endTime.getTime() - item.startTime.getTime()) / 3_600_000;
      }
    });
    orders.forEach(item => {
      const bucket = byDay.get(dayKey(item.createdAt));
      if (bucket) {
        bucket.cafeteriaOrders += 1;
        bucket.cafeteriaRevenue += item.totalAmount;
      }
    });

    const acknowledged = emergencies.filter(item => item.acknowledgedAt);
    const responseMinutes = acknowledged.map(item => (item.acknowledgedAt!.getTime() - item.reportedAt.getTime()) / 60_000);
    return {
      range: { from: start.toISOString(), to: end.toISOString(), days },
      summary: {
        emergencies: emergencies.length,
        bookings: bookings.filter(item => item.status !== 'CANCELLED').length,
        bookingHours: bookings.filter(item => item.status !== 'CANCELLED').reduce((total, item) => total + Math.max(0, item.endTime.getTime() - item.startTime.getTime()) / 3_600_000, 0),
        cafeteriaOrders: orders.length,
        cafeteriaRevenue: orders.reduce((total, item) => total + item.totalAmount, 0),
        acknowledgementRate: emergencies.length ? acknowledged.length / emergencies.length : null,
        averageAcknowledgementMinutes: responseMinutes.length ? responseMinutes.reduce((total, value) => total + value, 0) / responseMinutes.length : null,
      },
      trend,
    };
  }
}

export const analyticsService = new AnalyticsService();
