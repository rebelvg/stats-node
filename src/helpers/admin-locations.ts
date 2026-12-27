import { RouterContext } from '@koa/router';
import { IP } from '../models/ip';
import { ILocation } from './interfaces';

// The absence of the field distinguishes a public response from a cache miss.
export async function getAdminLocations(
  ctx: RouterContext,
  ips: string[],
): Promise<(ip: string) => { location?: ILocation | null }> {
  if (ctx.state.user?.isAdmin !== true) {
    return () => ({});
  }

  ctx.set('Cache-Control', 'private, no-store');

  const locations = new Map<string, ILocation>();
  const addresses = [...new Set(ips.filter(Boolean))];

  if (addresses.length) {
    const records = await IP.find(
      { ip: { $in: addresses }, 'api.status': 'success' },
      { projection: { ip: 1, 'api.country': 1, 'api.city': 1, _id: 0 } },
    );

    for (const { ip, api } of records) {
      if (api?.country || api?.city) {
        locations.set(ip, {
          country: api.country || null,
          city: api.city || null,
        });
      }
    }
  }

  return (ip) => ({ location: locations.get(ip) ?? null });
}
