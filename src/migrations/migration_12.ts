import { Db } from 'mongodb';

export async function up(db: Db): Promise<void> {
  for (const name of ['streams', 'subscribers']) {
    const sessions = db.collection(name);

    await sessions.createIndex({ channel: 1, connectCreated: -1, _id: -1 });
    await sessions.createIndex({ channel: 1, connectUpdated: -1, _id: -1 });
    await sessions.createIndex({ channel: 1, originUpdatedAt: -1 });
  }
}
