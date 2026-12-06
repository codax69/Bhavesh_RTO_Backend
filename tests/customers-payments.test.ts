import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  customerCreateSchema,
  customerListQuerySchema,
  customerPatchSchema,
  expiringSoonQuerySchema,
} from '../src/modules/customers/schemas.js';
import {
  categoryLabel,
  effectiveEndDate,
  pendingAmount,
  serializeBaseCustomer,
  serializeFitnessCustomer,
  serializeTaxCustomer,
} from '../src/modules/customers/serializers.js';
import { manualReceiptSchema, recordPaymentSchema } from '../src/modules/payments/schemas.js';
import { buildMessage } from '../src/modules/reminders/templates.js';

describe('customer schemas and serializers', () => {
  it('validates create payload and rejects missing category or invalid phone', () => {
    const ok = customerCreateSchema.safeParse({
      name: 'Ramesh Patel',
      contact_number: '+91 9876543210',
      category: 'insurance',
      amount_total: 1500.5,
      start_date: '2026-01-01',
      end_date: '2026-12-31',
    });
    assert.equal(ok.success, true);
    if (ok.success) {
      assert.equal(ok.data.amount_total, '1500.50');
    }

    const noCategory = customerCreateSchema.safeParse({
      name: 'Ramesh',
      contact_number: '9876543210',
      amount_total: '100',
    });
    assert.equal(noCategory.success, false);

    const badPhone = customerCreateSchema.safeParse({
      name: 'Ramesh',
      contact_number: '123',
      category: 'puc',
      amount_total: '100',
    });
    assert.equal(badPhone.success, false);
  });

  it('caps list page_size and parses patch/query schemas', () => {
    const query = customerListQuerySchema.parse({ page: '2', page_size: '50000', is_broker: 'true' });
    assert.equal(query.page, 2);
    assert.equal(query.page_size, 10000);
    assert.equal(query.is_broker, true);

    assert.equal(customerPatchSchema.safeParse({ notes: 'updated' }).success, true);
    assert.equal(expiringSoonQuerySchema.parse({}).days, 30);
    assert.equal(expiringSoonQuerySchema.safeParse({ days: 0 }).success, false);
  });

  it('computes pending amount and legacy service date fallbacks', () => {
    const customer = {
      _id: '550e8400-e29b-41d4-a716-446655440000',
      name: 'Suresh',
      contactNumber: '9876543210',
      category: 'fitness',
      amountTotal: '2500.00',
      amountPaid: '1000.50',
      startDate: new Date('2026-01-01T00:00:00.000Z'),
      endDate: new Date('2026-12-31T00:00:00.000Z'),
      serviceDetails: {
        fitness_puc: { fitness_puc_start: '2026-02-01', fitness_puc_end: '2027-01-31' },
        permit: { permit_start: '2026-03-01', permit_end: '2027-02-28' },
      },
      needsReminder: true,
    };

    assert.equal(pendingAmount(customer), '1499.50');
    assert.equal(effectiveEndDate(customer, 'fitness'), '2027-01-31');
    assert.equal(serializeFitnessCustomer(customer).end_date, '2027-01-31');
    assert.equal(serializeTaxCustomer(customer).end_date, '2027-02-28');
    assert.equal(serializeBaseCustomer(customer, { count: 2, latest: 'Paid half' }).remarks_count, 2);
    assert.equal(categoryLabel('odit'), 'Audit');
  });
});

describe('payment schemas and reminder templates', () => {
  it('validates payment and manual receipt schemas', () => {
    const valid = recordPaymentSchema.safeParse({
      customer_id: '550e8400-e29b-41d4-a716-446655440000',
      amount: '500',
      method: 'upi',
    });
    assert.equal(valid.success, true);

    const zero = recordPaymentSchema.safeParse({
      customer_id: '550e8400-e29b-41d4-a716-446655440000',
      amount: '0',
    });
    assert.equal(zero.success, false);

    const manual = manualReceiptSchema.safeParse({ name: 'Walk-in Client', amount_total: 250 });
    assert.equal(manual.success, true);
  });

  it('builds reminder message safely without interpreting replacement patterns', () => {
    const msg = buildMessage({
      category: 'insurance',
      name: 'A $100 & $& Co',
      endDate: '2026-12-06T00:00:00.000Z',
    });
    assert.match(msg, /A \$100 & \$& Co/);
    assert.match(msg, /06 Dec 2026/);
    assert.match(buildMessage({ category: 'unknown', name: 'Test', endDate: null }), /N\/A/);
  });
});
