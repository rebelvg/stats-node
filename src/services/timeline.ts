import { ObjectId } from 'mongodb';
import { DEFAULT_LIVE_DELAY_IN_MS } from '../config';
import { ILocation } from '../helpers/interfaces';
import { Service, IServiceModel } from '../models/service';
import { Stream } from '../models/stream';
import { Subscriber } from '../models/subscriber';

// Newest first. At equal timestamps, show a disconnect above its connect.
const sources = [
  { type: 'viewerLeft', model: Subscriber, field: 'connectUpdated' },
  { type: 'appStopped', model: Stream, field: 'connectUpdated' },
  { type: 'viewerJoined', model: Subscriber, field: 'connectCreated' },
  { type: 'appStarted', model: Stream, field: 'connectCreated' },
] as const;

const pageSize = 60;

export function parseCursor(value: string) {
  const match = /^(\d{1,15}):([0-3]):([a-f0-9]{24})$/.exec(value);

  if (!match) {
    return null;
  }

  return {
    time: new Date(Number(match[1])),
    rank: Number(match[2]),
    id: new ObjectId(match[3]),
  };
}

type Cursor = NonNullable<ReturnType<typeof parseCursor>>;

// Apply the same (time DESC, rank ASC, id DESC) ordering to each indexed
// query as to the merged result. A single poll can end many sessions at once.
function before(cursor: Cursor, field: string, rank: number) {
  if (rank === cursor.rank) {
    return {
      $or: [
        { [field]: { $lt: cursor.time } },
        { [field]: cursor.time, _id: { $lt: cursor.id } },
      ],
    };
  }

  return {
    [field]: rank > cursor.rank ? { $lte: cursor.time } : { $lt: cursor.time },
  };
}

function liveFilter(service: IServiceModel) {
  return {
    server: service.origin,
    protocol: service.protocol,
    originUpdatedAt: { $gte: service.originUpdatedAt },
  };
}

async function snapshot(
  channel: string,
  live: ReturnType<typeof liveFilter>[],
) {
  if (!live.length) {
    return { viewers: 0, streams: [] };
  }

  const filter = { channel, $or: live };
  const [viewers, streams] = await Promise.all([
    Subscriber.count(filter),
    Stream.find(filter, {
      projection: { app: 1, protocol: 1, connectCreated: 1 },
    }),
  ]);

  return {
    viewers,
    streams: streams.map(({ _id, app, protocol, connectCreated }) => ({
      id: _id,
      app,
      protocol,
      startedAt: connectCreated,
    })),
  };
}

export async function getTimeline(
  channel: string,
  cursor: Cursor | null,
  getLocations?: (
    ips: string[],
  ) => Promise<(ip: string) => { location?: ILocation | null }>,
) {
  const now = new Date();
  const services = await Service.find({
    originUpdatedAt: {
      $gte: new Date(now.getTime() - DEFAULT_LIVE_DELAY_IN_MS),
    },
  });
  const live = services.map(liveFilter);

  // Read only a page per source, even for channels with years of history.
  const [current, ...batches] = await Promise.all([
    cursor ? undefined : snapshot(channel, live),
    ...sources.map(async ({ model, type, field }, rank) => {
      const ending = field === 'connectUpdated';
      const includeIp = model === Subscriber && !!getLocations;
      const rows = await model.find(
        {
          channel,
          ...(ending && live.length ? { $nor: live } : {}),
          ...(cursor ? before(cursor, field, rank) : {}),
        },
        {
          projection: {
            ...(includeIp ? { ip: 1 } : {}),
            app: 1,
            protocol: 1,
            connectCreated: 1,
            connectUpdated: 1,
          },
          sort: { [field]: -1, _id: -1 },
          limit: pageSize + 1,
        },
      );

      return rows.map((row) => ({
        rank,
        type,
        viewerIp: includeIp ? row.ip : undefined,
        id: row._id.toString(),
        time: row[field],
        app: row.app,
        protocol: row.protocol,
        startedAt: ending ? row.connectCreated : undefined,
      }));
    }),
  ]);

  const merged = batches
    .flat()
    .sort(
      (a, b) =>
        b.time.getTime() - a.time.getTime() ||
        a.rank - b.rank ||
        b.id.localeCompare(a.id),
    );
  const last = merged[pageSize - 1];
  const page = merged.slice(0, pageSize);
  const locationFor = await getLocations?.(
    page.flatMap(({ viewerIp }) => (viewerIp ? [viewerIp] : [])),
  );

  return {
    channel,
    current: current && { ...current, asOf: now },
    events: page.map(({ rank, viewerIp, ...event }) => ({
      ...event,
      ...(event.type === 'viewerJoined' || event.type === 'viewerLeft'
        ? locationFor?.(viewerIp ?? '')
        : {}),
    })),
    nextCursor:
      merged.length > pageSize
        ? `${last.time.getTime()}:${last.rank}:${last.id}`
        : null,
  };
}
