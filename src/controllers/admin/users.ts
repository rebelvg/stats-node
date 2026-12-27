import { Next } from 'koa';
import * as Router from '@koa/router';
import { getAdminLocations } from '../../helpers/admin-locations';

import { IUserModel, User } from '../../models/user';
import { ObjectId } from 'mongodb';

export async function find(ctx: Router.RouterContext, next: Next) {
  const users = await User.find(
    {},
    {
      sort: {
        isAdmin: -1,
        isStreamer: -1,
        createdAt: -1,
      },
    },
  );

  const locationFor = await getAdminLocations(
    ctx,
    users.map((user) => user.ipUpdated),
  );

  ctx.body = {
    users: users.map((user) => ({ ...user, ...locationFor(user.ipUpdated) })),
  };
}

export async function update(ctx: Router.RouterContext, next: Next) {
  const body = <Partial<IUserModel>>ctx.request.body;

  await User.updateOne(
    { _id: new ObjectId(ctx.params.id) },
    {
      ...body,
    },
  );

  const user = await User.findOne({ _id: new ObjectId(ctx.params.id) });
  const locationFor = await getAdminLocations(
    ctx,
    user ? [user.ipUpdated] : [],
  );

  ctx.body = {
    user: user && { ...user, ...locationFor(user.ipUpdated) },
  };
}
