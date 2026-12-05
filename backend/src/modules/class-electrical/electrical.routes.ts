import { Role } from '@prisma/client';
import { Router } from 'express';
import { z } from 'zod';
import { authenticate, requireRoles } from '../../middleware/authGuard';
import { recordAudit } from '../../utils/audit';
import { sendSuccess } from '../../utils/response';
import { roomIdSchema, settingsSchema } from './electrical.protocol';
import { listElectricalRooms, readElectricalRoom, saveElectricalSettings, switchRelay } from './electrical.service';

export const electricalRoutes = Router();
electricalRoutes.use(authenticate, requireRoles(Role.ADMIN));
const outputSchema = z.object({ on: z.boolean() }).strict();
const channelSchema = z.coerce.number().int().min(1).max(8);

electricalRoutes.get('/rooms', async (_req, res, next) => {
  try { sendSuccess(res, await listElectricalRooms()); } catch (error) { next(error); }
});

electricalRoutes.get('/rooms/:roomId', async (req, res, next) => {
  try { sendSuccess(res, await readElectricalRoom(roomIdSchema.parse(req.params.roomId))); }
  catch (error) { next(error); }
});

electricalRoutes.patch('/rooms/:roomId/settings', async (req, res, next) => {
  try {
    const roomId = roomIdSchema.parse(req.params.roomId);
    const settings = settingsSchema.parse(req.body);
    const result = await saveElectricalSettings(roomId, settings);
    await recordAudit({ actorId: req.user?.userId, action: 'electrical.settings', targetType: 'room', targetId: roomId, metadata: settings });
    sendSuccess(res, result);
  } catch (error) { next(error); }
});

electricalRoutes.post('/rooms/:roomId/relays/:channel', async (req, res, next) => {
  try {
    const roomId = roomIdSchema.parse(req.params.roomId);
    const channel = channelSchema.parse(req.params.channel);
    const { on } = outputSchema.parse(req.body);
    const commandId = await switchRelay(roomId, channel, on);
    await recordAudit({
      actorId: req.user?.userId, action: 'electrical.relay', targetType: 'room', targetId: roomId,
      metadata: { channel, on, commandId },
    });
    sendSuccess(res, { commandId }, 'Relay command sent', 202);
  } catch (error) { next(error); }
});
