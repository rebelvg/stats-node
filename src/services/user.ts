import { ObjectId } from 'mongodb';

import { IUserModel, User } from '../models/user';

class UserService {
  public getPublicProfile({ _id, name }: IUserModel) {
    return { _id, name };
  }

  public getById(id: string) {
    if (!id) {
      return null;
    }

    return User.findOne({
      _id: new ObjectId(id),
    });
  }

  public async findStreamers() {
    const streamers = await User.find({ isStreamer: true });

    return streamers.map(({ _id, name, streamKey }) => ({
      _id,
      name,
      streamKey,
    }));
  }

  public async getMapByIds(
    userIds: string[],
  ): Promise<Record<string, IUserModel>> {
    const userRecords = await User.find({
      _id: {
        $in: userIds.map((id) => new ObjectId(id)),
      },
    });

    const userMap: Record<string, IUserModel> = {};

    for (const userRecord of userRecords) {
      userMap[userRecord._id.toString()] = userRecord;
    }

    return userMap;
  }
}

export const userService = new UserService();
