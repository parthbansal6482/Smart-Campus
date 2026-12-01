import { api } from './api';
import { ApiResponse, Building, ClassSchedule, Room, Booking, BookingStatus, RoomCalendar } from '../types';

export const classroomService = {
  getBuildings: async (): Promise<Building[]> => {
    const res = await api.get<ApiResponse<Building[]>>('/classrooms/buildings');
    return res.data.data;
  },

  getRooms: async (params?: { buildingId?: string; isOccupied?: boolean }): Promise<Room[]> => {
    const res = await api.get<ApiResponse<Room[]>>('/classrooms/rooms', { params });
    return res.data.data;
  },

  getRoomById: async (id: string): Promise<Room> => {
    const res = await api.get<ApiResponse<Room>>(`/classrooms/rooms/${id}`);
    return res.data.data;
  },

  updateFacilities: async (id: string, facilities: { hasAC?: boolean; hasProjector?: boolean; isOccupied?: boolean }): Promise<Room> => {
    const res = await api.patch<ApiResponse<Room>>(`/classrooms/rooms/${id}/facilities`, facilities);
    return res.data.data;
  },

  createBuilding: async (data: Pick<Building, 'name' | 'code' | 'latitude' | 'longitude' | 'floorCount'>): Promise<Building> => {
    const res = await api.post<ApiResponse<Building>>('/classrooms/buildings', data);
    return res.data.data;
  },

  createRoom: async (data: { buildingId: string; roomNumber: string; floor: number; capacity: number; hasAC: boolean; hasProjector: boolean }): Promise<Room> => {
    const res = await api.post<ApiResponse<Room>>('/classrooms/rooms', data);
    return res.data.data;
  },

  updateRoom: async (id: string, data: { roomNumber?: string; floor?: number; capacity?: number }): Promise<Room> => {
    const res = await api.patch<ApiResponse<Room>>(`/classrooms/rooms/${id}`, data);
    return res.data.data;
  },

  getBookings: async (all = true): Promise<Booking[]> => {
    const res = await api.get<ApiResponse<Booking[]>>('/classrooms/bookings', { params: { all } });
    return res.data.data;
  },

  getCalendar: async (date: string, params?: { buildingId?: string; roomId?: string }): Promise<RoomCalendar> => {
    const res = await api.get<ApiResponse<RoomCalendar>>('/classrooms/calendar', { params: { date, ...params } });
    return res.data.data;
  },

  createSlotBooking: async (data: { roomId: string; bookingDate: string; slotStartMinute: number; purpose?: string }): Promise<Booking> => {
    const res = await api.post<ApiResponse<Booking>>('/classrooms/bookings/slot', data);
    return res.data.data;
  },

  updateBookingStatus: async (id: string, status: BookingStatus): Promise<Booking> => {
    const res = await api.patch<ApiResponse<Booking>>(`/classrooms/bookings/${id}/status`, { status });
    return res.data.data;
  },

  getSchedules: async (roomId?: string): Promise<ClassSchedule[]> => {
    const res = await api.get<ApiResponse<ClassSchedule[]>>('/classrooms/schedules', { params: { roomId } });
    return res.data.data;
  },

  createSchedule: async (data: Omit<ClassSchedule, 'id' | 'room'>): Promise<ClassSchedule> => {
    const res = await api.post<ApiResponse<ClassSchedule>>('/classrooms/schedules', data);
    return res.data.data;
  },

  updateSchedule: async (id: string, data: Partial<Omit<ClassSchedule, 'id' | 'room' | 'roomId'>>): Promise<ClassSchedule> => {
    const res = await api.patch<ApiResponse<ClassSchedule>>(`/classrooms/schedules/${id}`, data);
    return res.data.data;
  },

  deleteSchedule: async (id: string): Promise<void> => {
    await api.delete(`/classrooms/schedules/${id}`);
  },
};
