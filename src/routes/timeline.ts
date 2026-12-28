import Router from '@koa/router';
import { z } from 'zod';
import { getAdminLocations } from '../helpers/admin-locations';
import { Channel, ChannelTypeEnum } from '../models/channel';
import { Stream } from '../models/stream';
import { getTimeline, parseCursor } from '../services/timeline';

export const router = new Router();

const query = z.object({
  channel: z.string().min(1).optional(),
  cursor: z.string().optional(),
});

router.get('/', async (ctx) => {
  ctx.set('Cache-Control', 'private, no-store');
  const params = query.safeParse(ctx.query);

  if (!params.success) {
    return ctx.throw(400, 'invalid_timeline_query');
  }

  const { channel, cursor } = params.data;
  const before = cursor === undefined ? null : parseCursor(cursor);

  if (cursor !== undefined && (!before || !channel)) {
    return ctx.throw(400, 'invalid_timeline_cursor');
  }

  const admin = ctx.state.user?.isAdmin === true;
  const publicFilter = { type: ChannelTypeEnum.PUBLIC };

  // Recheck access on every page, even when the cursor is valid.
  if (
    before &&
    channel &&
    !admin &&
    !(await Channel.findOne({ name: channel, ...publicFilter }))
  ) {
    return ctx.throw(404, 'channel_not_found');
  }

  let channels: string[] | undefined;

  if (!before) {
    const names = (
      await Channel.find(admin ? {} : publicFilter, {
        projection: { name: 1 },
      })
    ).map((row) => row.name);

    if (admin) {
      names.push(
        ...(await Stream.distinct<string>('channel', {
          channel: { $type: 'string' },
        })),
      );
    }
    channels = [...new Set(names)].sort();
    if (channel && !channels.includes(channel)) {
      return ctx.throw(404, 'channel_not_found');
    }
  }

  const selected =
    channel ?? (channels?.includes('main') ? 'main' : channels?.[0]);

  if (!selected) {
    ctx.body = { channel: null, channels, events: [], nextCursor: null };

    return;
  }

  const timeline = await getTimeline(
    selected,
    before,
    admin ? (ips) => getAdminLocations(ctx, ips) : undefined,
  );

  ctx.body = { channels, ...timeline };
});
