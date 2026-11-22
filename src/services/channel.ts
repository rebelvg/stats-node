import { ObjectId } from 'mongodb';

import { Channel, ChannelTypeEnum, IChannelModel } from '../models/channel';
import { Stream } from '../models/stream';

class ChannelService {
  public async addChannel(channelName: string) {
    const channelRecord = await Channel.findOne({ name: channelName });

    if (!channelRecord) {
      await Channel.create({
        name: channelName,
        type: ChannelTypeEnum.PRIVATE,
        channelCreatedAt: new Date(),
      });

      return;
    }
  }

  public async setType(id: string, type: ChannelTypeEnum) {
    const channelId = new ObjectId(id);
    const result = await Channel.updateOne({ _id: channelId }, { type });

    if (result.matchedCount > 0) {
      return;
    }

    const stream = await Stream.findOne({ _id: channelId });

    if (!stream) {
      return;
    }

    const channel = await Channel.findOne({ name: stream.channel });

    if (channel?._id) {
      await Channel.updateOne({ _id: channel._id }, { type });

      return;
    }

    const firstStoredStream = await Stream.findOne(
      { channel: stream.channel },
      { sort: { _id: 1 } },
    );

    if (!firstStoredStream) {
      return;
    }

    await Channel.upsertTypeForStream(
      firstStoredStream._id,
      stream.channel,
      firstStoredStream.connectCreated,
      type,
    );
  }

  public async getChannelsByType(
    type: ChannelTypeEnum,
  ): Promise<IChannelModel[]> {
    const channels = await Channel.find({ type });

    return channels;
  }

  public getChannels() {
    return Stream.aggregate([
      { $match: { channel: { $type: 'string' } } },
      {
        $group: {
          _id: '$channel',
          streamId: { $min: '$_id' },
          channelCreatedAt: { $min: '$connectCreated' },
          latestStreamStartedAt: { $max: '$connectCreated' },
        },
      },
      { $sort: { latestStreamStartedAt: -1, _id: 1 } },
      {
        $lookup: {
          from: 'channels',
          localField: '_id',
          foreignField: 'name',
          as: 'channel',
        },
      },
      {
        $replaceWith: {
          $mergeObjects: [
            {
              _id: '$streamId',
              name: '$_id',
              type: ChannelTypeEnum.PRIVATE,
              channelCreatedAt: '$channelCreatedAt',
            },
            { $arrayElemAt: ['$channel', 0] },
            { latestStreamStartedAt: '$latestStreamStartedAt' },
          ],
        },
      },
    ]);
  }
}

export const channelService = new ChannelService();
