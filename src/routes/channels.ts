import Router from '@koa/router';

import { Stream } from '../models/stream';
import { Subscriber } from '../models/subscriber';
import _ from 'lodash';
import { User } from '../models/user';
import { ObjectId } from 'mongodb';

import { channelService } from '../services/channel';
import { ChannelTypeEnum } from '../models/channel';
import { generateURLs } from '../helpers/functions';
import { EnumProtocols } from '../helpers/interfaces';
import { DEFAULT_LIVE_DELAY_IN_MS, WEB_DEFAULT_APP } from '../config';
import { getAdminLocations } from '../helpers/admin-locations';
import { Service } from '../models/service';

export const router = new Router();

// Live records also contain private connection data. Only return public fields.
const connectionFields = [
  '_id',
  'app',
  'server',
  'channel',
  'connectId',
  'connectCreated',
  'connectUpdated',
  'bytes',
  'duration',
  'bitrate',
  'protocol',
  'userId',
  'createdAt',
  'updatedAt',
  'originUpdatedAt',
];

router.get('/', async (ctx) => {
  const isAdmin = !!ctx.state.user?.isAdmin;

  const lastTimestamp = new Date(Date.now() - DEFAULT_LIVE_DELAY_IN_MS);

  const serviceRecords = await Service.find({
    originUpdatedAt: {
      $gte: lastTimestamp,
    },
  });

  const channelsPublic = await channelService.getChannelsByType(
    ChannelTypeEnum.PUBLIC,
  );

  const channelNamesPublic = channelsPublic.map((c) => c.name);

  const streamRecordsAll =
    serviceRecords.length > 0
      ? await Stream.find(
          {
            channel: !isAdmin
              ? {
                  $in: channelNamesPublic,
                }
              : {
                  $exists: true,
                },
            $or: [
              ...serviceRecords.map((s) => {
                return {
                  protocol: s.protocol,
                  server: s.origin,
                  originUpdatedAt: {
                    $gte: s.originUpdatedAt,
                  },
                };
              }),
            ],
          },
          {
            sort: {
              connectCreated: 1,
              protocol: -1,
            },
          },
        )
      : [];

  const subscriberRecordAll = await Subscriber.find(
    {
      streamIds: {
        $in: streamRecordsAll.map((s) => s._id),
      },
      $or: [
        ...serviceRecords.map((s) => {
          return {
            protocol: s.protocol,
            server: s.origin,
            originUpdatedAt: {
              $gte: s.originUpdatedAt,
            },
          };
        }),
      ],
    },
    {
      sort: {
        connectCreated: 1,
      },
    },
  );

  const locationFor = await getAdminLocations(ctx, [
    ...streamRecordsAll.map((s) => s.ip),
    ...subscriberRecordAll.map((s) => s.ip),
  ]);

  const userRecordsAll = await User.find({
    _id: {
      $in: streamRecordsAll.map((s) => s.userId!),
    },
  });

  const channelNames = _.chain(streamRecordsAll)
    .map((s) => s.channel)
    .uniq()
    .value();

  const channels = await Promise.all(
    channelNames.map(async (channel) => {
      const streamRecords = _.filter(streamRecordsAll, { channel });

      return {
        streams: await Promise.all(
          streamRecords.map((stream) => {
            const userRecord = _.find(
              userRecordsAll,
              (u) => u._id.toString() === stream.userId?.toString(),
            );

            const subscribers = _.filter(subscriberRecordAll, (s) =>
              s.streamIds
                .map((id) => id.toString())
                .includes(stream._id.toString()),
            );

            return {
              ..._.pick(stream, [
                ...connectionFields,
                'lastBitrate',
                'totalConnectionsCount',
                'peakViewersCount',
              ]),
              ...locationFor(stream.ip),
              userName: userRecord?.name || null,
              subscribers: subscribers.map((subscriber) => ({
                ..._.pick(subscriber, [...connectionFields, 'streamIds']),
                ...locationFor(subscriber.ip),
              })),
            };
          }),
        ),
      };
    }),
  );

  ctx.body = {
    channels,
  };
});

router.get('/:channel', async (ctx) => {
  const { channel } = ctx.params;

  const lastTimestamp = new Date(Date.now() - DEFAULT_LIVE_DELAY_IN_MS);

  const serviceRecords = await Service.find({
    originUpdatedAt: {
      $gte: lastTimestamp,
    },
  });

  const streamRecords =
    serviceRecords.length > 0
      ? await Stream.find(
          {
            channel,
            $or: [
              ...serviceRecords.map((s) => {
                return {
                  protocol: s.protocol,
                  server: s.origin,
                  originUpdatedAt: {
                    $gte: s.originUpdatedAt,
                  },
                };
              }),
            ],
          },
          {
            sort: {
              connectCreated: 1,
              protocol: -1,
            },
          },
        )
      : [];

  const locationFor = await getAdminLocations(
    ctx,
    streamRecords.map((s) => s.ip),
  );

  const streams = await Promise.all(
    streamRecords.map(
      async ({
        _id,
        ip,
        duration,
        bitrate,
        lastBitrate,
        connectCreated,
        app,
        server,
        userId,
        protocol,
      }) => {
        const userRecord = userId
          ? await User.findOne({
              _id: new ObjectId(userId),
            })
          : null;

        const subscribers = await Subscriber.find({
          streamIds: {
            $in: [_id],
          },
          $or: serviceRecords.map((s) => {
            return {
              protocol: s.protocol,
              server: s.origin,
              originUpdatedAt: {
                $gte: s.originUpdatedAt,
              },
            };
          }),
        });

        const encodeClients = _.filter(streamRecords, (s) => {
          return (
            s.app === app &&
            s.channel === channel &&
            ([EnumProtocols.HLS, EnumProtocols.MPD].includes(s.protocol) ||
              s.channel !== WEB_DEFAULT_APP)
          );
        });

        let viewers = subscribers.length;

        if (protocol === EnumProtocols.RTMP && encodeClients.length > 0) {
          viewers -= 1;
        }

        return {
          _id,
          ...locationFor(ip),
          name: channel,
          app,
          viewers: Math.max(viewers, 0),
          duration,
          bitrate,
          lastBitrate,
          startTime: connectCreated,
          protocol,
          userName: userRecord?.name || null,
          origin: server,
          urls: generateURLs({
            channel,
            app,
            protocol,
            origin: server,
          }),
        };
      },
    ),
  );

  ctx.body = {
    streams,
  };
});
