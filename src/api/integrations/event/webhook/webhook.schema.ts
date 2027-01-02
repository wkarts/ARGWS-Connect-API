import { JSONSchema7 } from 'json-schema';
import { v4 } from 'uuid';

import { EventController } from '../event.controller';

const phoneNumbers: JSONSchema7 = {
  type: 'array',
  maxItems: 100,
  uniqueItems: true,
  items: { type: 'string', maxLength: 40 },
};

export const webhookSchema: JSONSchema7 = {
  $id: v4(),
  type: 'object',
  properties: {
    webhook: {
      type: 'object',
      properties: {
        enabled: { type: 'boolean' },
        url: { type: 'string', maxLength: 500 },
        headers: { type: 'object' },
        byEvents: { type: 'boolean' },
        base64: { type: 'boolean' },
        phoneNumbers,
        events: {
          type: 'array',
          minItems: 0,
          items: {
            type: 'string',
            enum: EventController.events,
          },
        },
        additionalTargets: {
          type: 'array',
          maxItems: 10,
          items: {
            type: 'object',
            properties: {
              name: { type: 'string', maxLength: 80 },
              enabled: { type: 'boolean' },
              url: { type: 'string', maxLength: 500 },
              headers: { type: 'object', additionalProperties: { type: 'string' } },
              byEvents: { type: 'boolean' },
              phoneNumbers,
              events: { type: 'array', items: { type: 'string', enum: EventController.events } },
            },
            required: ['enabled', 'url'],
            allOf: [
              {
                if: { properties: { enabled: { const: true } } },
                then: { properties: { url: { pattern: '^https?://' } } },
              },
            ],
          },
        },
      },
      required: ['enabled', 'url'],
      allOf: [
        { if: { properties: { enabled: { const: true } } }, then: { properties: { url: { pattern: '^https?://' } } } },
      ],
    },
  },
  required: ['webhook'],
};
