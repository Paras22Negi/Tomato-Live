// Validation rules shared by several modules.
export const locationSchema = {
  type: 'object',
  required: ['lat', 'lng'],
  properties: {
    lat: { type: 'number', minimum: -85, maximum: 85 }, // Redis GEO stops at 85 degrees,
    lng: { type: 'number', minimum: -180, maximum: 180 },
  },
};

export const idParams = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'string', format: 'uuid' } },
};
