const EARTH_RADIUS_M = 6_371_000;
const ROAD_FACTOR = 1.3; // roads are longer than a straight line
const SPEED_M_PER_S = 20_000 / 3600; // 20 km/h in city traffic
const COOKING_S = 15 * 60;
const FIND_RIDER_S = 5 * 60;
const HANDOVER_S = 2 * 60;

// Haversine: distance between two points on a sphere.
export function distanceMeters(a, b) {
  const rad = (deg) => (deg * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2
    + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(h));
}

const travelSeconds = (a, b) => (distanceMeters(a, b) * ROAD_FACTOR) / SPEED_M_PER_S;

// Seconds until delivery: the time each remaining stage needs, added up.
// rider is their last known position, or null.
export function etaSeconds(order, rider, now = Date.now()) {
  const pickup = { lat: order.pickup_lat, lng: order.pickup_lng };
  const drop = { lat: order.drop_lat, lng: order.drop_lng };
  const lastLeg = HANDOVER_S + travelSeconds(pickup, drop);
  const inStage = (now - new Date(order.updated_at).getTime()) / 1000;

  switch (order.status) {
    case 'PLACED': return Math.round(COOKING_S + FIND_RIDER_S + lastLeg);
    case 'ACCEPTED': return Math.round(Math.max(COOKING_S - inStage, 60) + FIND_RIDER_S + lastLeg);
    case 'READY': return Math.round((rider ? travelSeconds(rider, pickup) : FIND_RIDER_S) + lastLeg);
    case 'PICKED_UP': return Math.round(travelSeconds(rider ?? pickup, drop));
    case 'DELIVERED': return 0;
    default: return null; // cancelled
  }
}

// What a customer sees about the live state of an order.
export function trackingState(order, rider, now = Date.now()) {
  const eta = etaSeconds(order, rider, now);
  return {
    order_id: order.id,
    status: order.status,
    rider: order.rider_id && { id: order.rider_id, lat: rider?.lat ?? null, lng: rider?.lng ?? null },
    eta_seconds: eta,
    eta_at: eta === null ? null : new Date(now + eta * 1000).toISOString(),
    at: new Date(now).toISOString(),
  };
}
