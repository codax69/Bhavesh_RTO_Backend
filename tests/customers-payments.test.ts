import './setupEnv.js';
import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import mongoose from 'mongoose';
import {
  customerCreateSchema,
  customerListQuerySchema,
  customerPatchSchema,
  expiringSoonQuerySchema,
  sendReminderSchema,
  trashListQuerySchema,
} from '../src/modules/customers/schemas.js';
import { Customer } from '../src/models/Customer.js';
import { MessageLog } from '../src/models/MessageLog.js';
import { Payment } from '../src/models/Payment.js';
import { Remark } from '../src/models/Remark.js';
import {
  categoryLabel,
  effectiveEndDate,
  extractCustomerServices,
  pendingAmount,
  serializeBaseCustomer,
  serializeFitnessCustomer,
  serializeTaxCustomer,
  serializeTransferCustomer,
} from '../src/modules/customers/serializers.js';
import {
  buildFilter,
  deleteCustomer,
  listTrashedCustomers,
  permanentlyDeleteCustomer,
  restoreCustomer,
  retryCustomerDeletionRecovery,
} from '../src/modules/customers/service.js';
import { ManualReceipt } from '../src/models/ManualReceipt.js';
import { WhatsAppTemplate } from '../src/models/WhatsAppTemplate.js';
import { monthlyCollection } from '../src/modules/dashboard/service.js';
import { overallReceipts } from '../src/modules/payments/service.js';
import { getRemark, listRemarks, updateRemark } from '../src/modules/remarks/service.js';
import { generatePdfReceipt } from '../src/modules/payments/pdf.js';
import {
  manualReceiptSchema,
  recordPaymentSchema,
  sendReceiptWhatsAppSchema,
} from '../src/modules/payments/schemas.js';
import { updateWhatsAppTemplateSchema } from '../src/modules/reminders/schemas.js';
import {
  applyTemplatePlaceholders,
  buildCustomerVariables,
  buildMessage,
  DEFAULT_TEMPLATES,
  formatReminderFromTemplates,
  renderCustomerReminder,
  renderReceiptCaption,
  updateWhatsAppTemplate,
} from '../src/modules/reminders/templates.js';
import { previewReminder, sendReminder } from '../src/modules/reminders/service.js';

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

    const trashQuery = trashListQuerySchema.parse({ search: '  ramesh  ', page: '2', page_size: '50000' });
    assert.equal(trashQuery.search, 'ramesh');
    assert.equal(trashQuery.page, 2);
    assert.equal(trashQuery.page_size, 10000);

    const agentQuery = customerListQuerySchema.parse({ rto_agent_name: '  Rajesh  ' });
    assert.equal(agentQuery.rto_agent_name, 'Rajesh');
    assert.deepEqual(buildFilter(agentQuery).$and, [
      { deletedAt: null },
      {
        $or: [
          { rtoAgentName: { $regex: 'Rajesh', $options: 'i' } },
          { 'serviceDetails.broker.rto_agent_name': { $regex: 'Rajesh', $options: 'i' } },
        ],
      },
    ]);

    const aliasFilter = JSON.stringify(buildFilter(customerListQuerySchema.parse({ agent_name: 'Kiran' })));
    assert.match(aliasFilter, /Kiran/);

    const aliBrokerFilter = buildFilter(
      customerListQuerySchema.parse({ is_broker: 'true', rto_agent_name: 'ali' }),
    );
    const agentClause = aliBrokerFilter.$and?.find((c) => Array.isArray((c as { $or?: unknown[] }).$or)) as {
      $or: Array<{ rtoAgentName?: { $regex: string; $options: string } }>;
    };
    const rxSpec = agentClause.$or[0]!.rtoAgentName!;
    const rx = new RegExp(rxSpec.$regex, rxSpec.$options);
    assert.equal(rx.test('Alice'), true);
    assert.equal(rx.test('Bob'), false);
  });

  it('serializes deleted_at and defaults deletedAt to null on customer tree models', () => {
    const active = serializeBaseCustomer({
      _id: '550e8400-e29b-41d4-a716-446655440000',
      name: 'Active User',
      contactNumber: '9876543210',
      category: 'insurance',
      amountTotal: '100.00',
      amountPaid: '0.00',
      deletedAt: null,
    });
    assert.equal(active.deleted_at, null);

    const deletedAt = new Date('2026-12-08T10:00:00.000Z');
    const trashed = serializeBaseCustomer({
      _id: '550e8400-e29b-41d4-a716-446655440000',
      name: 'Trashed User',
      contactNumber: '9876543210',
      category: 'insurance',
      amountTotal: '100.00',
      amountPaid: '0.00',
      deletedAt,
    });
    assert.equal(trashed.deleted_at, '2026-12-08T10:00:00.000Z');

    assert.equal(Customer.schema.path('deletedAt').options.default, null);
    assert.equal(Payment.schema.path('deletedAt').options.default, null);
    assert.equal(Remark.schema.path('deletedAt').options.default, null);
    assert.equal(MessageLog.schema.path('deletedAt').options.default, null);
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

  it('extracts per-service entries for multi-service customers and brokers', () => {
    const regularServices = extractCustomerServices({
      isBroker: false,
      category: 'insurance',
      categories: ['insurance', 'license', 'puc'],
      startDate: new Date('2026-01-01T00:00:00.000Z'),
      endDate: new Date('2026-12-31T00:00:00.000Z'),
      serviceDetails: {
        insurance: {
          company_name: 'HDFC Ergo',
          policy_type: 'Comprehensive',
          policy_number: 'POL-9988',
          insurance_start: '2026-01-01',
          insurance_end: '2026-12-31',
        },
        license: {
          license_type: 'MCWG + LMV',
          license_number: 'GJ05-2026001',
          license_start: '2026-02-01',
          license_end: '2036-01-31',
        },
        puc: {
          puc_start: '2026-06-01',
          puc_end: '2026-12-01',
        },
      },
    });
    assert.equal(regularServices.length, 3);
    assert.deepEqual(regularServices[0], {
      key: 'insurance',
      label: 'Insurance',
      start_date: '2026-01-01',
      end_date: '2026-12-31',
      details: 'HDFC Ergo • Comprehensive • Policy: POL-9988',
    });
    assert.equal(regularServices[1]?.details, 'MCWG + LMV • License: GJ05-2026001');
    assert.equal(regularServices[2]?.end_date, '2026-12-01');

    const brokerServices = extractCustomerServices({
      isBroker: true,
      category: 'broker',
      categories: ['transfer', 'other'],
      rtoName: 'Surat RTO',
      applicationNumber: 'APP-42',
      dateOfWork: new Date('2026-04-15T00:00:00.000Z'),
      serviceDetails: {
        broker: {
          services: ['transfer', 'other'],
          other_service: 'Duplicate RC',
          date_of_work: '2026-04-15',
        },
      },
    });
    assert.equal(brokerServices.length, 2);
    assert.equal(brokerServices[0]?.label, 'Transfer');
    assert.equal(brokerServices[0]?.details, 'RTO: Surat RTO • App: APP-42');
    assert.equal(brokerServices[1]?.label, 'Other (Duplicate RC)');
    assert.equal(brokerServices[1]?.start_date, '2026-04-15');
  });

  it('formats customizable WhatsApp templates in a single pass and validates template/send schemas', async () => {
    const vars = buildCustomerVariables(
      {
        name: 'Patel {end_date}',
        contactNumber: '9876543210',
        vehicleNumber: 'GJ05AB1234',
        category: 'insurance',
        categories: ['insurance', 'puc'],
        amountTotal: '2000.00',
        amountPaid: '500.00',
        startDate: new Date('2026-01-01T00:00:00.000Z'),
        endDate: new Date('2026-12-31T00:00:00.000Z'),
      },
      'insurance',
      'RCT-001',
    );
    const formatted = formatReminderFromTemplates(
      {
        ...DEFAULT_TEMPLATES,
        header: 'HEADER {vehicle_number}',
        insurance: 'Hi {name}, services: {services}, due {amount_pending}, ref {receipt_number}, keep {unknown}',
      },
      'insurance',
      vars,
    );
    assert.equal(
      formatted,
      'HEADER GJ05AB1234\n\nHi Patel {end_date}, services: Insurance, PUC, due ₹1,500.00, ref RCT-001, keep {unknown}',
    );
    assert.equal(applyTemplatePlaceholders('Hello {name}', { name: 'World' }), 'Hello World');

    assert.equal(sendReminderSchema.safeParse({ category: 'puc', message: 'Custom text' }).success, true);
    assert.equal(sendReminderSchema.safeParse({ message: '   ' }).success, false);
    assert.equal(sendReceiptWhatsAppSchema.safeParse({ message: 'Custom caption' }).success, true);
    assert.equal(updateWhatsAppTemplateSchema.safeParse({ body: '' }).success, true);

    const pdf = await generatePdfReceipt(
      {
        name: 'Multi Service Customer',
        contactNumber: '9876543210',
        vehicleNumber: 'GJ05AB1234',
        category: 'insurance',
        categories: ['insurance', 'fitness'],
        amountTotal: '3000.00',
        startDate: new Date('2026-01-01T00:00:00.000Z'),
        endDate: new Date('2026-12-31T00:00:00.000Z'),
        serviceDetails: {
          insurance: { company_name: 'ICICI Lombard', policy_number: 'POL123' },
          fitness: { fitness_start: '2026-01-01', fitness_end: '2027-01-01' },
        },
      },
      [],
      0,
      3000,
    );
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
    assert.equal(pdf.subarray(pdf.length - 64).includes(Buffer.from('%%EOF')), true);
  });

  it('validates and serializes standard customer transfer service details', async () => {
    const valid = customerCreateSchema.safeParse({
      name: 'Kiran Shah',
      contact_number: '9876543210',
      category: 'transfer',
      categories: ['transfer', 'insurance'],
      amount_total: '4500',
      start_date: '2026-12-09',
      end_date: '2027-12-08',
      service_details: {
        transfer: {
          buyer_name: 'Kiran Shah',
          seller_name: 'Amit Desai',
          transfer_date: '2026-12-09',
          rto_office: 'GJ-05 Surat',
          hpt_hpa: 'hpt',
        },
        insurance: {
          insurance_start: '2026-12-09',
          insurance_end: '2027-12-08',
        },
      },
    });
    assert.equal(valid.success, true);
    if (valid.success) {
      assert.deepEqual(valid.data.service_details.transfer, {
        buyer_name: 'Kiran Shah',
        seller_name: 'Amit Desai',
        transfer_date: '2026-12-09',
        rto_office: 'GJ-05 Surat',
        hpt_hpa: 'hpt',
      });
    }

    const emptyHptHpa = customerCreateSchema.safeParse({
      name: 'Kiran Shah',
      contact_number: '9876543210',
      category: 'transfer',
      amount_total: '1500',
      service_details: {
        transfer: {
          buyer_name: 'Kiran Shah',
          seller_name: 'Amit Desai',
          transfer_date: '',
          rto_office: 'GJ-05 Surat',
          hpt_hpa: '',
        },
      },
    });
    assert.equal(emptyHptHpa.success, true);
    if (emptyHptHpa.success) {
      assert.equal((emptyHptHpa.data.service_details.transfer as Record<string, unknown>).hpt_hpa, null);
      assert.equal((emptyHptHpa.data.service_details.transfer as Record<string, unknown>).transfer_date, null);
    }

    const badTransfer = customerCreateSchema.safeParse({
      name: 'Kiran Shah',
      contact_number: '9876543210',
      category: 'transfer',
      amount_total: '1500',
      service_details: {
        transfer: {
          transfer_date: 'not-a-date',
          hpt_hpa: 'invalid',
        },
      },
    });
    assert.equal(badTransfer.success, false);

    const customerRecord = {
      _id: '550e8400-e29b-41d4-a716-446655440001',
      isBroker: false,
      name: 'Kiran Shah',
      contactNumber: '9876543210',
      vehicleNumber: 'GJ05AB1234',
      category: 'insurance',
      categories: ['insurance', 'transfer'],
      amountTotal: '4500.00',
      amountPaid: '1500.00',
      startDate: new Date('2026-12-09T00:00:00.000Z'),
      endDate: new Date('2027-12-08T00:00:00.000Z'),
      serviceDetails: {
        insurance: { insurance_start: '2026-12-09', insurance_end: '2027-12-08' },
        transfer: {
          buyer_name: 'Kiran Shah',
          seller_name: 'Amit Desai',
          transfer_date: '2026-12-10',
          rto_office: 'GJ-05 Surat',
          hpt_hpa: 'both',
        },
      },
    };
    const services = extractCustomerServices(customerRecord);
    assert.equal(services.length, 2);
    assert.deepEqual(services[1], {
      key: 'transfer',
      label: 'Transfer',
      start_date: '2026-12-10',
      end_date: null,
      details: 'Buyer: Kiran Shah • Seller: Amit Desai • RTO: GJ-05 Surat • HPT & HPA',
    });
    assert.equal(effectiveEndDate(customerRecord, 'transfer'), null);

    const serialized = serializeTransferCustomer(customerRecord);
    assert.equal(serialized.buyer_name, 'Kiran Shah');
    assert.equal(serialized.seller_name, 'Amit Desai');
    assert.equal(serialized.transfer_date, '2026-12-10');
    assert.equal(serialized.rto_office, 'GJ-05 Surat');
    assert.equal(serialized.hpt_hpa, 'both');
    assert.equal(serialized.end_date, null);
    assert.equal(serialized.is_broker, false);

    const parsedTransferQuery = customerListQuerySchema.safeParse({
      category: 'transfer',
      include_brokers: 'true',
      page_size: '100',
    });
    assert.equal(parsedTransferQuery.success, true);
    if (parsedTransferQuery.success) {
      assert.equal(parsedTransferQuery.data.include_brokers, true);
      const combinedFilter = buildFilter(parsedTransferQuery.data);
      const combinedJson = JSON.stringify(combinedFilter);
      assert.equal(combinedJson.includes('"isBroker":{"$ne":true}'), false);
      assert.equal(combinedJson.includes('"serviceDetails.broker.services":"transfer"'), true);

      const standardOnlyFilter = buildFilter({ category: 'transfer', page: 1, page_size: 20 });
      assert.equal(JSON.stringify(standardOnlyFilter).includes('"isBroker":{"$ne":true}'), true);
    }

    const brokerTransferRecord = {
      _id: '550e8400-e29b-41d4-a716-446655440099',
      isBroker: true,
      brokerName: 'Rajesh Broker',
      name: 'Dipen Trivedi',
      contactNumber: '9876543210',
      vehicleNumber: 'GJ05AB1234',
      category: 'broker',
      categories: ['transfer', 'hpt'],
      rtoName: 'RTO Surat',
      rtoAgentName: 'Agent Mahesh',
      applicationNumber: 'APP-99',
      city: 'Surat',
      caseType: 'mobile_otp',
      dateOfWork: new Date('2026-12-11T00:00:00.000Z'),
      notes: 'Urgent transfer',
      amountTotal: '2500.00',
      amountPaid: '1000.00',
      serviceDetails: {
        broker: {
          services: ['transfer', 'hpt'],
          other_service: '',
        },
      },
    };
    const serializedBroker = serializeTransferCustomer(brokerTransferRecord, 'transfer', {
      count: 2,
      latest: 'Called broker',
    });
    assert.equal(serializedBroker.is_broker, true);
    assert.equal(serializedBroker.broker_name, 'Rajesh Broker');
    assert.equal(serializedBroker.rto_name, 'RTO Surat');
    assert.equal(serializedBroker.rto_agent_name, 'Agent Mahesh');
    assert.equal(serializedBroker.application_number, 'APP-99');
    assert.equal(serializedBroker.city, 'Surat');
    assert.equal(serializedBroker.case_type, 'mobile_otp');
    assert.equal(serializedBroker.date_of_work, '2026-12-11');
    assert.equal(serializedBroker.transfer_date, null);
    assert.equal(serializedBroker.start_date, '2026-12-11');
    assert.equal(serializedBroker.end_date, null);
    assert.equal(serializedBroker.remarks_count, 2);
    assert.equal(serializedBroker.latest_remark, 'Called broker');

    const brokerTransferVars = buildCustomerVariables(brokerTransferRecord, 'transfer');
    assert.equal(brokerTransferVars.start_date, '11 Dec 2026');
    const transferWhatsAppMsg = formatReminderFromTemplates(
      DEFAULT_TEMPLATES,
      'transfer',
      brokerTransferVars,
    );
    assert.equal(transferWhatsAppMsg.includes('Vehicle Transfer Update'), true);
    assert.equal(transferWhatsAppMsg.includes('11 Dec 2026'), true);
    assert.equal(transferWhatsAppMsg.includes('Insurance Renewal Reminder'), false);

    const pdf = await generatePdfReceipt(customerRecord, [], 1500, 3000);
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
    assert.equal(pdf.subarray(pdf.length - 64).includes(Buffer.from('%%EOF')), true);
  });

  it('generates valid broker PDF receipt with RTO/Agent/App/City/WorkDate', async () => {
    const brokerPdf = await generatePdfReceipt(
      {
        _id: '550e8400-e29b-41d4-a716-446655440000',
        name: 'Dipen Trivedi',
        contactNumber: '9876543210',
        category: 'transfer',
        categories: ['transfer', 'hpt'],
        isBroker: true,
        brokerName: 'Rajesh Broker',
        vehicleNumber: 'GJ05AB1234',
        rtoName: 'RTO Surat',
        rtoAgentName: 'Agent Mahesh',
        applicationNumber: 'APP-2026-161',
        city: 'Surat',
        dateOfWork: new Date('2026-06-03T00:00:00.000Z'),
        amountTotal: '2500.00',
        amountPaid: '1500.00',
      },
      [],
      1500,
      1000,
      'Bhavesh Solanki',
    );
    assert.equal(brokerPdf.subarray(0, 5).toString(), '%PDF-');
    assert.equal(brokerPdf.subarray(brokerPdf.length - 64).includes(Buffer.from('%%EOF')), true);
  });
});

function createStandaloneTestHarness() {
  const softRecoveryStore = new Map<string, Record<string, any>>();
  const hardRecoveryStore = new Map<string, Record<string, any>>();
  const lockStore = new Map<string, Record<string, any>>();
  let failSoftDeleteOnce = false;
  let failSoftCompleteOnce = false;
  let failSoftBeforeWriteOnce = false;
  let lockAcquireCalls = 0;

  function makeRecoveryCollection(store: Map<string, Record<string, any>>, isSoft: boolean) {
    return {
      async replaceOne(filter: { _id: string }, doc: Record<string, any>) {
        store.set(filter._id, { _id: filter._id, ...structuredClone(doc) });
        return { acknowledged: true, matchedCount: 1, upsertedCount: 1 };
      },
      async updateOne(filter: { _id: string }, update: { $set?: Record<string, any> }) {
        if (isSoft && failSoftBeforeWriteOnce) {
          failSoftBeforeWriteOnce = false;
          throw new Error('soft recovery updateOne failed before write');
        }
        const existing = store.get(filter._id);
        if (!existing) return { acknowledged: true, matchedCount: 0 };
        store.set(filter._id, { ...existing, ...(update.$set ? structuredClone(update.$set) : {}) });
        if (isSoft && failSoftCompleteOnce) {
          failSoftCompleteOnce = false;
          throw new Error('soft recovery updateOne ack lost after completed');
        }
        return { acknowledged: true, matchedCount: 1 };
      },
      async findOne(filter: { _id: string }) {
        const doc = store.get(filter._id);
        return doc ? structuredClone(doc) : null;
      },
      async deleteOne(filter: { _id: string }) {
        if (isSoft && failSoftDeleteOnce) {
          failSoftDeleteOnce = false;
          throw new Error('soft recovery deleteOne failed');
        }
        store.delete(filter._id);
        return { acknowledged: true, deletedCount: 1 };
      },
    };
  }

  const fakeSoftRecoveriesCol = makeRecoveryCollection(softRecoveryStore, true);
  const fakeHardRecoveriesCol = makeRecoveryCollection(hardRecoveryStore, false);

  const fakeLocksCol = {
    async findOneAndUpdate(
      filter: { _id: string; $or?: Array<Record<string, any>> },
      update: { $set: Record<string, any> },
    ) {
      lockAcquireCalls += 1;
      const existing = lockStore.get(filter._id);
      const now = new Date();
      if (existing && existing.leaseExpiresAt instanceof Date && existing.leaseExpiresAt > now) {
        // Distinguish waiting from reentry: throw E11000 just like MongoDB's unique _id index
        // when another caller holds an active lease on the same customerId.
        throw Object.assign(new Error('E11000 duplicate key error on customer_locks'), { code: 11000 });
      }
      const next = { _id: filter._id, ...update.$set };
      lockStore.set(filter._id, next);
      return next;
    },
    async updateOne() {
      return { acknowledged: true };
    },
    async deleteOne(filter: { _id: string }) {
      lockStore.delete(filter._id);
      return { acknowledged: true };
    },
  };

  const conn = mongoose.connection as unknown as Record<string, any>;
  const origReadyStateDesc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(conn), 'readyState');
  const origCollection = conn.collection;
  const origStartSession = mongoose.startSession;

  Object.defineProperty(conn, 'readyState', { configurable: true, get: () => 1 });
  conn.collection = (name: string) => {
    if (name === 'customer_state_recoveries') return fakeSoftRecoveriesCol;
    if (name === 'deletion_recoveries') return fakeHardRecoveriesCol;
    if (name === 'customer_locks') return fakeLocksCol;
    throw new Error(`Unexpected collection: ${name}`);
  };
  (mongoose as unknown as Record<string, any>).startSession = async () => ({
    async withTransaction() {
      throw Object.assign(new Error('Transaction numbers are only allowed on a replica set member'), {
        code: 20,
      });
    },
    async endSession() {
      return undefined;
    },
  });

  return {
    recoveryStore: softRecoveryStore,
    hardRecoveryStore,
    setFailSoftDeleteOnce(value: boolean) {
      failSoftDeleteOnce = value;
    },
    setFailSoftCompleteOnce(value: boolean) {
      failSoftCompleteOnce = value;
    },
    setFailSoftBeforeWriteOnce(value: boolean) {
      failSoftBeforeWriteOnce = value;
    },
    getLockAcquireCalls() {
      return lockAcquireCalls;
    },
    resetLockAcquireCalls() {
      lockAcquireCalls = 0;
    },
    restore() {
      mock.restoreAll();
      if (origReadyStateDesc) {
        Object.defineProperty(conn, 'readyState', origReadyStateDesc);
      } else {
        delete conn.readyState;
      }
      conn.collection = origCollection;
      (mongoose as unknown as Record<string, any>).startSession = origStartSession;
    },
  };
}

function queryResult<T>(value: T) {
  return {
    session() {
      return this;
    },
    lean: async () => value,
  };
}

describe('standalone soft-delete and restore rollback safety', () => {
  const customerId = '550e8400-e29b-41d4-a716-446655440000';

  it('moves a customer with a payment and remark to trash without deleting linked records', async () => {
    const harness = createStandaloneTestHarness();
    let customerDeletedAt: Date | null = null;
    const payments: Array<{ _id: string; deletedAt: Date | null }> = [
      { _id: 'pay-1', deletedAt: null },
    ];
    const remarks: Array<{ _id: string; deletedAt: Date | null }> = [
      { _id: 'remark-1', deletedAt: null },
    ];
    let physicalDeleteCalls = 0;

    try {
      mock.method(Customer, 'findOne', () =>
        queryResult({
          _id: customerId,
          name: 'Restorable Customer',
          contactNumber: '9876543210',
          category: 'insurance',
          amountTotal: '1000.00',
          amountPaid: '250.00',
          deletedAt: customerDeletedAt,
        }),
      );
      mock.method(Customer, 'updateOne', (_filter: unknown, update: { $set?: { deletedAt?: Date | null } }) => {
        customerDeletedAt = update.$set?.deletedAt ?? null;
        return Promise.resolve({ matchedCount: 1, modifiedCount: 1 });
      });
      mock.method(Payment, 'find', () => ({ lean: async () => payments.map(({ _id }) => ({ _id })) }));
      mock.method(Remark, 'find', () => ({ lean: async () => remarks.map(({ _id }) => ({ _id })) }));
      mock.method(MessageLog, 'find', () => ({ lean: async () => [] }));
      mock.method(Payment, 'updateMany', (_filter: unknown, update: { $set?: { deletedAt?: Date | null } }) => {
        for (const payment of payments) payment.deletedAt = update.$set?.deletedAt ?? null;
        return Promise.resolve({ matchedCount: payments.length, modifiedCount: payments.length });
      });
      mock.method(Remark, 'updateMany', (_filter: unknown, update: { $set?: { deletedAt?: Date | null } }) => {
        for (const remark of remarks) remark.deletedAt = update.$set?.deletedAt ?? null;
        return Promise.resolve({ matchedCount: remarks.length, modifiedCount: remarks.length });
      });
      mock.method(MessageLog, 'updateMany', async () => ({ matchedCount: 0, modifiedCount: 0 }));
      mock.method(Customer, 'deleteOne', async () => {
        physicalDeleteCalls += 1;
        return { deletedCount: 1 };
      });
      mock.method(Payment, 'deleteMany', async () => {
        physicalDeleteCalls += 1;
        return { deletedCount: 1 };
      });
      mock.method(Remark, 'deleteMany', async () => {
        physicalDeleteCalls += 1;
        return { deletedCount: 1 };
      });
      mock.method(MessageLog, 'deleteMany', async () => {
        physicalDeleteCalls += 1;
        return { deletedCount: 1 };
      });

      await deleteCustomer(customerId);

      assert.ok(customerDeletedAt instanceof Date);
      assert.equal(payments.length, 1);
      assert.equal(remarks.length, 1);
      assert.equal(payments[0]?.deletedAt?.getTime(), customerDeletedAt.getTime());
      assert.equal(remarks[0]?.deletedAt?.getTime(), customerDeletedAt.getTime());
      assert.equal(physicalDeleteCalls, 0);
      assert.equal(harness.recoveryStore.has(customerId), false);
    } finally {
      harness.restore();
    }
  });

  it('does not delete linked records if a trashed customer is restored before permanent deletion', async () => {
    const harness = createStandaloneTestHarness();
    const trashedAt = new Date('2026-12-01T10:00:00.000Z');
    let customerDeletedAt: Date | null = trashedAt;
    const payments = [{ _id: 'pay-1', customer: customerId }];
    const remarks = [{ _id: 'remark-1', customer: customerId }];
    let customerDeleteFilter: Record<string, any> | null = null;
    let dependentDeleteCalls = 0;

    try {
      mock.method(Customer, 'findById', () =>
        queryResult({ _id: customerId, name: 'Restored Customer', deletedAt: trashedAt }),
      );
      mock.method(Customer, 'deleteOne', async (filter: Record<string, any>) => {
        customerDeleteFilter = filter;
        customerDeletedAt = null;
        return { deletedCount: 0 };
      });
      mock.method(Customer, 'exists', async () => ({ _id: customerId }));
      mock.method(Payment, 'find', () => ({ lean: async () => payments }));
      mock.method(Remark, 'find', () => ({ lean: async () => remarks }));
      mock.method(MessageLog, 'find', () => ({ lean: async () => [] }));
      mock.method(Payment, 'deleteMany', async () => {
        dependentDeleteCalls += 1;
        return { deletedCount: 1 };
      });
      mock.method(Remark, 'deleteMany', async () => {
        dependentDeleteCalls += 1;
        return { deletedCount: 1 };
      });
      mock.method(MessageLog, 'deleteMany', async () => {
        dependentDeleteCalls += 1;
        return { deletedCount: 0 };
      });

      await assert.rejects(
        permanentlyDeleteCustomer(customerId),
        /Move customer to trash before permanently deleting/,
      );

      assert.deepEqual(customerDeleteFilter, { _id: customerId, deletedAt: { $ne: null } });
      assert.equal(customerDeletedAt, null);
      assert.equal(dependentDeleteCalls, 0);
      assert.equal(payments.length, 1);
      assert.equal(remarks.length, 1);
      assert.equal(harness.hardRecoveryStore.has(customerId), false);
    } finally {
      harness.restore();
    }
  });

  it('runs dependent compensations independently before restoring customer on trash rollback, and retains recovery state on partial rollback failure', async () => {
    const harness = createStandaloneTestHarness();
    const ops: string[] = [];
    let paymentUpdateCalls = 0;
    let remarkRollbackCalls = 0;
    let logRollbackCalls = 0;
    let customerActiveRestoreCalled = false;

    try {
      mock.method(Customer, 'findOne', () =>
        queryResult({
          _id: customerId,
          name: 'Ramesh',
          contactNumber: '9876543210',
          category: 'insurance',
          amountTotal: '1000.00',
          amountPaid: '0.00',
          deletedAt: null,
        }),
      );
      mock.method(Customer, 'updateOne', (_filter: unknown, update: { $set?: { deletedAt?: Date | null } }) => {
        if (update.$set?.deletedAt === null) {
          customerActiveRestoreCalled = true;
          ops.push('customer:restore-active');
        } else {
          ops.push('customer:trash');
        }
        return Promise.resolve({ matchedCount: 1, modifiedCount: 1 });
      });

      mock.method(Payment, 'find', () => ({ lean: async () => [{ _id: 'pay-1' }] }));
      mock.method(Remark, 'find', () => ({ lean: async () => [{ _id: 'rem-1' }] }));
      mock.method(MessageLog, 'find', () => ({ lean: async () => [{ _id: 'log-1' }] }));

      mock.method(Payment, 'updateMany', (_f: unknown, update: { $set?: { deletedAt?: Date | null } }) => {
        paymentUpdateCalls += 1;
        if (update.$set?.deletedAt === null) {
          ops.push('payment:rollback-fail');
          if (paymentUpdateCalls === 2) {
            return Promise.reject(new Error('payment rollback failed'));
          }
          ops.push('payment:rollback-ok');
        } else {
          ops.push('payment:trash');
        }
        return Promise.resolve({ matchedCount: 1, modifiedCount: 1 });
      });

      mock.method(Remark, 'updateMany', (_f: unknown, update: { $set?: { deletedAt?: Date | null } }) => {
        if (update.$set?.deletedAt === null) {
          remarkRollbackCalls += 1;
          ops.push('remark:rollback-ok');
        } else {
          ops.push('remark:trash-fail');
          return Promise.reject(new Error('remark trash failed'));
        }
        return Promise.resolve({ matchedCount: 1, modifiedCount: 1 });
      });

      mock.method(MessageLog, 'updateMany', (_f: unknown, update: { $set?: { deletedAt?: Date | null } }) => {
        if (update.$set?.deletedAt === null) {
          logRollbackCalls += 1;
          ops.push('log:rollback-ok');
        } else {
          ops.push('log:trash');
        }
        return Promise.resolve({ matchedCount: 1, modifiedCount: 1 });
      });

      await assert.rejects(deleteCustomer(customerId), (err: unknown) => {
        assert.ok(err instanceof AggregateError);
        assert.match(err.message, /recovery state retained/);
        return true;
      });

      // Remark & MessageLog compensations ran independently despite Payment rollback failing,
      // customer was NOT restored to active, and recovery state was retained.
      assert.equal(remarkRollbackCalls, 1);
      assert.equal(logRollbackCalls, 1);
      assert.equal(customerActiveRestoreCalled, false);
      assert.equal(harness.recoveryStore.has(customerId), true);
      assert.equal(harness.recoveryStore.get(customerId)?.kind, 'trash');
      assert.equal(harness.hardRecoveryStore.size, 0);

      // Completing recovery retries independent compensations and then restores customer to active.
      const recovered = await retryCustomerDeletionRecovery(customerId);
      assert.equal(recovered, true);
      assert.equal(customerActiveRestoreCalled, true);
      assert.equal(harness.recoveryStore.has(customerId), false);
      assert.equal(ops.at(-1), 'customer:restore-active');
    } finally {
      harness.restore();
    }
  });

  it('waits for all dependent rollback promises to finish before restoring customer to active', async () => {
    const harness = createStandaloneTestHarness();
    const ops: string[] = [];
    let customerDeletedAt: Date | null = null;
    let resolveLogRollback!: () => void;
    const logRollbackGate = new Promise<void>((resolve) => {
      resolveLogRollback = resolve;
    });
    let deletePromise: Promise<void> | undefined;

    try {
      mock.method(Customer, 'findOne', () =>
        queryResult({ _id: customerId, name: 'Ramesh', deletedAt: customerDeletedAt }),
      );
      mock.method(Customer, 'updateOne', (_f: unknown, update: { $set?: { deletedAt?: Date | null } }) => {
        customerDeletedAt = update.$set?.deletedAt ?? null;
        ops.push(customerDeletedAt === null ? 'customer:rollback' : 'customer:trash');
        return Promise.resolve({ matchedCount: 1, modifiedCount: 1 });
      });
      mock.method(Payment, 'find', () => ({ lean: async () => [{ _id: 'pay-1' }] }));
      mock.method(Remark, 'find', () => ({ lean: async () => [{ _id: 'rem-1' }] }));
      mock.method(MessageLog, 'find', () => ({ lean: async () => [{ _id: 'log-1' }] }));

      mock.method(Payment, 'updateMany', async (_f: unknown, update: { $set?: { deletedAt?: Date | null } }) => {
        if (update.$set?.deletedAt === null) {
          ops.push('payment:rollback:done');
        } else {
          ops.push('payment:trash');
        }
        return { matchedCount: 1, modifiedCount: 1 };
      });
      mock.method(Remark, 'updateMany', async (_f: unknown, update: { $set?: { deletedAt?: Date | null } }) => {
        if (update.$set?.deletedAt === null) {
          ops.push('remark:rollback:done');
          return { matchedCount: 1, modifiedCount: 1 };
        }
        throw new Error('remark update failed');
      });
      mock.method(MessageLog, 'updateMany', async (_f: unknown, update: { $set?: { deletedAt?: Date | null } }) => {
        if (update.$set?.deletedAt === null) {
          ops.push('log:rollback:start');
          await logRollbackGate;
          ops.push('log:rollback:done');
        } else {
          ops.push('log:trash');
        }
        return { matchedCount: 1, modifiedCount: 1 };
      });

      let capturedRejection: unknown = null;
      deletePromise = deleteCustomer(customerId).catch((err) => {
        capturedRejection = err;
      });
      for (let i = 0; i < 10 && !ops.includes('log:rollback:start'); i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }

      assert.equal(ops.includes('log:rollback:start'), true);
      assert.equal(ops.includes('customer:rollback'), false);
      assert.ok(customerDeletedAt !== null);

      resolveLogRollback();
      await deletePromise;
      assert.match(String((capturedRejection as Error | undefined)?.message || ''), /remark update failed/);

      assert.equal(harness.recoveryStore.has(customerId), false);
      assert.equal(customerDeletedAt, null);

      const customerRollbackIdx = ops.indexOf('customer:rollback');
      const paymentDoneIdx = ops.indexOf('payment:rollback:done');
      const remarkDoneIdx = ops.indexOf('remark:rollback:done');
      const logDoneIdx = ops.indexOf('log:rollback:done');
      assert.notEqual(customerRollbackIdx, -1);
      assert.notEqual(paymentDoneIdx, -1);
      assert.notEqual(remarkDoneIdx, -1);
      assert.notEqual(logDoneIdx, -1);
      assert.equal(customerRollbackIdx, ops.length - 1);
      assert.ok(paymentDoneIdx < customerRollbackIdx);
      assert.ok(remarkDoneIdx < customerRollbackIdx);
      assert.ok(logDoneIdx < customerRollbackIdx);
    } finally {
      resolveLogRollback?.();
      await deletePromise?.catch(() => undefined);
      harness.restore();
    }
  });

  it('retains recovery record when Customer.updateOne outcome is uncertain and clears when confirmed not applied', async () => {
    const harness = createStandaloneTestHarness();
    let findOneThrows = true;

    try {
      let findCall = 0;
      mock.method(Customer, 'findOne', () => {
        findCall += 1;
        if (findCall === 1) {
          return queryResult({ _id: customerId, name: 'Ramesh', deletedAt: null });
        }
        return {
          session() {
            return this;
          },
          lean: async () => {
            if (findOneThrows) throw new Error('read failed after ack loss');
            return { _id: customerId, deletedAt: null };
          },
        };
      });
      mock.method(Customer, 'updateOne', (_f: unknown, update: { $set?: { deletedAt?: Date | null } }) => {
        if (update.$set?.deletedAt === null) {
          return Promise.resolve({ matchedCount: 1, modifiedCount: 1 });
        }
        return Promise.reject(new Error('write ack lost'));
      });
      mock.method(Payment, 'find', () => ({ lean: async () => [] }));
      mock.method(Remark, 'find', () => ({ lean: async () => [] }));
      mock.method(MessageLog, 'find', () => ({ lean: async () => [] }));

      await assert.rejects(deleteCustomer(customerId), /write ack lost/);
      assert.equal(harness.recoveryStore.has(customerId), true);

      // Clear retained record via recovery, then simulate a failure where Customer is confirmed unchanged.
      assert.equal(await retryCustomerDeletionRecovery(customerId), true);
      assert.equal(harness.recoveryStore.has(customerId), false);

      findCall = 0;
      findOneThrows = false;
      await assert.rejects(deleteCustomer(customerId), /write ack lost/);
      assert.equal(harness.recoveryStore.has(customerId), false);
    } finally {
      harness.restore();
    }
  });

  it('rolls back amountPaid and deletedAt on post-recompute read failure, persists completion state, and proves lock reentry', async () => {
    const harness = createStandaloneTestHarness();
    const trashedAt = new Date('2026-12-01T10:00:00.000Z');
    const state: {
      customerDeletedAt: Date | null;
      paymentDeletedAt: Date | null;
      remarkDeletedAt: Date | null;
      logDeletedAt: Date | null;
      amountPaid: string;
    } = {
      customerDeletedAt: trashedAt,
      paymentDeletedAt: trashedAt,
      remarkDeletedAt: trashedAt,
      logDeletedAt: trashedAt,
      amountPaid: '0.00',
    };
    let shouldFailCustomerReadAfterRecompute = true;

    try {
      mock.method(Customer, 'findOne', () =>
        queryResult(
          shouldFailCustomerReadAfterRecompute && state.amountPaid === '500.00'
            ? Promise.reject(new Error('post-recompute read failed'))
            : {
                _id: customerId,
                name: 'Restorable',
                contactNumber: '9876543210',
                category: 'insurance',
                categories: ['insurance'],
                amountTotal: '1000.00',
                amountPaid: state.amountPaid,
                deletedAt: state.customerDeletedAt,
                createdAt: new Date('2026-11-01T00:00:00.000Z'),
                updatedAt: new Date('2026-12-01T00:00:00.000Z'),
              },
        ),
      );
      mock.method(Customer, 'updateOne', (_f: unknown, update: Record<string, any>) => {
        if (update.$set) {
          if ('deletedAt' in update.$set) state.customerDeletedAt = update.$set.deletedAt;
          if ('amountPaid' in update.$set) state.amountPaid = String(update.$set.amountPaid);
        }
        if ('amountPaid' in update) {
          state.amountPaid = String(update.amountPaid);
        }
        return Promise.resolve({ matchedCount: 1, modifiedCount: 1 });
      });

      mock.method(Payment, 'find', () => ({ lean: async () => [{ _id: 'pay-1' }] }));
      mock.method(Remark, 'find', () => ({ lean: async () => [{ _id: 'rem-1' }] }));
      mock.method(MessageLog, 'find', () => ({ lean: async () => [{ _id: 'log-1' }] }));

      let paymentRollbackFail = false;
      mock.method(Payment, 'updateMany', (_f: unknown, update: { $set?: { deletedAt?: Date | null } }) => {
        if (paymentRollbackFail && update.$set?.deletedAt !== null) {
          return Promise.reject(new Error('dependent compensation failed'));
        }
        state.paymentDeletedAt = update.$set?.deletedAt ?? null;
        return Promise.resolve({ matchedCount: 1, modifiedCount: 1 });
      });
      mock.method(Remark, 'updateMany', (_f: unknown, update: { $set?: { deletedAt?: Date | null } }) => {
        state.remarkDeletedAt = update.$set?.deletedAt ?? null;
        return Promise.resolve({ matchedCount: 1, modifiedCount: 1 });
      });
      mock.method(MessageLog, 'updateMany', (_f: unknown, update: { $set?: { deletedAt?: Date | null } }) => {
        state.logDeletedAt = update.$set?.deletedAt ?? null;
        return Promise.resolve({ matchedCount: 1, modifiedCount: 1 });
      });
      mock.method(Payment, 'aggregate', () => ({
        session() {
          return this;
        },
        then(resolve: (val: Array<{ total: number }>) => void, reject: (err: Error) => void) {
          return Promise.resolve([{ total: 500 }]).then(resolve, reject);
        },
      }));
      mock.method(Remark, 'aggregate', async () => []);

      // Fails after recomputeAmountPaid wrote amountPaid='500.00': both deletedAt and amountPaid must roll back.
      await assert.rejects(restoreCustomer(customerId), /post-recompute read failed/);
      assert.equal(state.customerDeletedAt?.getTime(), trashedAt.getTime());
      assert.equal(state.paymentDeletedAt?.getTime(), trashedAt.getTime());
      assert.equal(state.remarkDeletedAt?.getTime(), trashedAt.getTime());
      assert.equal(state.logDeletedAt?.getTime(), trashedAt.getTime());
      assert.equal(state.amountPaid, '0.00');
      assert.equal(harness.recoveryStore.has(customerId), false);

      // If completion write fails BEFORE persisting 'completed', restore rolls back rather than reporting success.
      shouldFailCustomerReadAfterRecompute = false;
      harness.setFailSoftBeforeWriteOnce(true);
      await assert.rejects(restoreCustomer(customerId), /soft recovery updateOne failed before write/);
      assert.equal(state.customerDeletedAt?.getTime(), trashedAt.getTime());
      assert.equal(state.amountPaid, '0.00');

      // If completion write persists 'completed' before throwing (ack loss), preserve the completed
      // transition without running compensation (even if a dependent compensation would fail).
      harness.setFailSoftCompleteOnce(true);
      harness.setFailSoftDeleteOnce(true);
      paymentRollbackFail = true;
      const uncertainCompleted = await restoreCustomer(customerId);
      assert.equal(uncertainCompleted.success, true);
      assert.equal(state.customerDeletedAt, null);
      assert.equal(state.paymentDeletedAt, null);
      assert.equal(state.amountPaid, '500.00');
      assert.equal(harness.recoveryStore.get(customerId)?.status, 'completed');
      assert.equal(await retryCustomerDeletionRecovery(customerId), true);
      assert.equal(harness.recoveryStore.has(customerId), false);
      assert.equal(state.customerDeletedAt, null);

      // Reset to trashed state and verify normal restore + lock reentry + cleanup fallback.
      paymentRollbackFail = false;
      state.customerDeletedAt = trashedAt;
      state.paymentDeletedAt = trashedAt;
      state.remarkDeletedAt = trashedAt;
      state.logDeletedAt = trashedAt;
      state.amountPaid = '0.00';

      harness.resetLockAcquireCalls();
      harness.setFailSoftDeleteOnce(true);
      const result = await restoreCustomer(customerId);
      assert.equal(result.success, true);
      assert.equal(result.message, 'Customer restored.');
      assert.equal(result.data.deleted_at, null);
      assert.equal(result.data.amount_paid, '500.00');
      // Proves recomputeAmountPaid reused the outer lock (1 distributed lock acquisition total).
      assert.equal(harness.getLockAcquireCalls(), 1);
      assert.equal(harness.recoveryStore.get(customerId)?.status, 'completed');

      assert.equal(await retryCustomerDeletionRecovery(customerId), true);
      assert.equal(harness.recoveryStore.has(customerId), false);
      assert.equal(state.customerDeletedAt, null);
      assert.equal(state.amountPaid, '500.00');
    } finally {
      harness.restore();
    }
  });

  it('resolves pending recovery before permanent delete so an active restored customer cannot be overwritten/deleted', async () => {
    const harness = createStandaloneTestHarness();

    try {
      harness.recoveryStore.set(customerId, {
        _id: customerId,
        kind: 'trash',
        status: 'pending',
        rollbackDeletedAt: null,
        paymentIds: ['pay-1'],
        remarkIds: [],
        logIds: [],
        updatedAt: new Date(),
      });

      let customerDeletedAt: Date | null = new Date('2026-12-01T00:00:00.000Z');
      mock.method(Payment, 'updateMany', (_f: unknown, update: { $set?: { deletedAt?: Date | null } }) => {
        if (update.$set?.deletedAt === null) return Promise.resolve({ matchedCount: 1 });
        return Promise.resolve({ matchedCount: 1 });
      });
      mock.method(Customer, 'updateOne', (_f: unknown, update: { $set?: { deletedAt?: Date | null } }) => {
        if (update.$set && 'deletedAt' in update.$set) {
          customerDeletedAt = update.$set.deletedAt ?? null;
        }
        return Promise.resolve({ matchedCount: 1 });
      });
      mock.method(Customer, 'findById', () =>
        queryResult({
          _id: customerId,
          name: 'Active After Recovery',
          deletedAt: customerDeletedAt,
        }),
      );

      await assert.rejects(
        permanentlyDeleteCustomer(customerId),
        /Move customer to trash before permanently deleting/,
      );
      assert.equal(customerDeletedAt, null);
      assert.equal(harness.recoveryStore.has(customerId), false);
      assert.equal(harness.hardRecoveryStore.has(customerId), false);
    } finally {
      harness.restore();
    }
  });

  it('clears stale hard-delete snapshot when customer and dependents remain intact, and uses _id tiebreaker in trash sort', async () => {
    const harness = createStandaloneTestHarness();

    try {
      harness.hardRecoveryStore.set(customerId, {
        _id: customerId,
        customer: { _id: customerId, deletedAt: new Date('2026-12-01T00:00:00.000Z') },
        payments: [{ _id: 'pay-1' }],
        remarks: [{ _id: 'rem-1' }],
        logs: [{ _id: 'log-1' }],
        updatedAt: new Date(),
      });

      mock.method(Customer, 'exists', async () => ({ _id: customerId }));
      mock.method(Payment, 'countDocuments', async () => 1);
      mock.method(Remark, 'countDocuments', async () => 1);
      mock.method(MessageLog, 'countDocuments', async () => 1);
      mock.method(Customer, 'findById', () =>
        queryResult({
          _id: customerId,
          name: 'Trashed',
          deletedAt: new Date('2026-12-01T00:00:00.000Z'),
        }),
      );
      mock.method(Payment, 'find', () => ({ lean: async () => [{ _id: 'pay-1' }] }));
      mock.method(Remark, 'find', () => ({ lean: async () => [{ _id: 'rem-1' }] }));
      mock.method(MessageLog, 'find', () => ({ lean: async () => [{ _id: 'log-1' }] }));
      mock.method(Customer, 'deleteOne', async () => ({ deletedCount: 1 }));
      mock.method(Payment, 'deleteMany', async () => ({ deletedCount: 1 }));
      mock.method(Remark, 'deleteMany', async () => ({ deletedCount: 1 }));
      mock.method(MessageLog, 'deleteMany', async () => ({ deletedCount: 1 }));

      await permanentlyDeleteCustomer(customerId);
      assert.equal(harness.hardRecoveryStore.has(customerId), false);

      let capturedSort: Record<string, number> | null = null;
      mock.method(Customer, 'countDocuments', async () => 0);
      mock.method(Customer, 'find', () => ({
        sort(spec: Record<string, number>) {
          capturedSort = spec;
          return {
            skip() {
              return {
                limit() {
                  return { lean: async () => [] };
                },
              };
            },
          };
        },
      }));
      await listTrashedCustomers({ protocol: 'http', get: () => 'localhost', originalUrl: '/api/customers/trash' } as any, {
        page: 1,
        page_size: 20,
      });
      assert.deepEqual(capturedSort, { deletedAt: -1, createdAt: -1, _id: -1 });
    } finally {
      harness.restore();
    }
  });

  it('aborts/compensates restoreCustomer when remarksFor fails inside locked transition', async () => {
    const harness = createStandaloneTestHarness();
    const trashedAt = new Date('2026-12-01T10:00:00.000Z');
    let customerDeletedAt: Date | null = trashedAt;
    let amountPaid = '0.00';

    try {
      mock.method(Customer, 'findOne', () =>
        queryResult({
          _id: customerId,
          name: 'Restorable',
          contactNumber: '9876543210',
          category: 'insurance',
          amountTotal: '1000.00',
          amountPaid,
          deletedAt: customerDeletedAt,
        }),
      );
      mock.method(Customer, 'updateOne', (_f: unknown, update: Record<string, any>) => {
        if (update.$set) {
          if ('deletedAt' in update.$set) customerDeletedAt = update.$set.deletedAt;
          if ('amountPaid' in update.$set) amountPaid = String(update.$set.amountPaid);
        }
        if ('amountPaid' in update) amountPaid = String(update.amountPaid);
        return Promise.resolve({ matchedCount: 1 });
      });
      mock.method(Payment, 'find', () => ({ lean: async () => [] }));
      mock.method(Remark, 'find', () => ({ lean: async () => [] }));
      mock.method(MessageLog, 'find', () => ({ lean: async () => [] }));
      mock.method(Payment, 'aggregate', () => ({
        session() {
          return this;
        },
        then(resolve: (val: Array<{ total: number }>) => void) {
          return Promise.resolve([{ total: 250 }]).then(resolve);
        },
      }));
      mock.method(Remark, 'aggregate', () => Promise.reject(new Error('remarksFor read failed')));

      await assert.rejects(restoreCustomer(customerId), /remarksFor read failed/);
      assert.equal(customerDeletedAt?.getTime(), trashedAt.getTime());
      assert.equal(amountPaid, '0.00');
    } finally {
      harness.restore();
    }
  });

  it('hides and rejects remarks whose parent customer is trashed, including text-only updates', async () => {
    const harness = createStandaloneTestHarness();
    const remarkId = '660e8400-e29b-41d4-a716-446655440000';

    try {
      mock.method(Remark, 'find', () => ({
        sort() {
          return {
            populate() {
              return {
                lean: async () => [
                  {
                    _id: remarkId,
                    customer: { _id: customerId, name: 'Trashed', vehicleNumber: null, deletedAt: new Date() },
                    text: 'Hidden remark',
                    createdAt: new Date(),
                    updatedAt: new Date(),
                  },
                ],
              };
            },
          };
        },
      }));
      const list = await listRemarks();
      assert.equal(list.total, 0);

      mock.method(Remark, 'findOne', () => ({
        populate() {
          return {
            lean: async () => ({
              _id: remarkId,
              customer: { _id: customerId, name: 'Trashed', vehicleNumber: null, deletedAt: new Date() },
              text: 'Hidden remark',
              createdAt: new Date(),
              updatedAt: new Date(),
            }),
          };
        },
        lean: async () => ({
          _id: remarkId,
          customer: customerId,
          text: 'Hidden remark',
        }),
      }));
      await assert.rejects(getRemark(remarkId), /Remark not found/);

      mock.method(Customer, 'exists', async () => null);
      await assert.rejects(updateRemark(remarkId, { text: 'New text' }), /Remark not found/);
    } finally {
      harness.restore();
    }
  });

  it('enforces WhatsApp 4096-char text and 1024-char receipt caption limits on templates and rendering', async () => {
    const harness = createStandaloneTestHarness();

    try {
      let savedOverrides: Array<{ key: string; body: string }> = [];
      mock.method(WhatsAppTemplate, 'find', () => ({ lean: async () => savedOverrides }));
      mock.method(WhatsAppTemplate, 'findOneAndUpdate', (_f: unknown, doc: { key: string; body: string }) => ({
        lean: async () => {
          savedOverrides = [...savedOverrides.filter((item) => item.key !== doc.key), doc];
          return doc;
        },
      }));

      await assert.rejects(
        updateWhatsAppTemplate('receipt_customer', 'x'.repeat(1025)),
        /1024 characters/,
      );
      await assert.rejects(
        updateWhatsAppTemplate('header', 'h'.repeat(4000)),
        /4096-character limit/,
      );

      // Even if a template fits before expansion, placeholder expansion > 1024 / > 4096 is rejected.
      savedOverrides = [{ key: 'receipt_customer', body: `${'a'.repeat(1000)} {name}` }];
      await assert.rejects(
        renderReceiptCaption('customer', {
          name: 'b'.repeat(50),
          category: 'insurance',
          amountTotal: '100',
          amountPaid: '0',
        }),
        /1024-character limit/,
      );

      savedOverrides = [
        { key: 'header', body: '' },
        { key: 'insurance', body: `${'a'.repeat(4050)} {name}` },
      ];
      await assert.rejects(
        renderCustomerReminder({
          name: 'b'.repeat(60),
          category: 'insurance',
          amountTotal: '100',
          amountPaid: '0',
        }),
        /4096-character limit/,
      );
    } finally {
      harness.restore();
    }
  });

  it('retries standalone monthlyCollection and overallReceipts when customer/payment state shifts mid-read', async () => {
    const harness = createStandaloneTestHarness();

    try {
      let custCall = 0;
      const stableCustomer = {
        _id: customerId,
        name: 'A',
        contactNumber: '9876543210',
        category: 'insurance',
        categories: ['insurance'],
        amountTotal: '100.00',
        amountPaid: '100.00',
        startDate: new Date('2026-06-03T00:00:00.000Z'),
        updatedAt: new Date('2026-06-03T00:00:00.000Z'),
      };
      mock.method(Customer, 'find', () => {
        custCall += 1;
        // Call 1 (initial) vs Call 2 (verify) differ on attempt 1; Call 3 & 4 match on attempt 2.
        const rows =
          custCall === 2
            ? [{ ...stableCustomer, updatedAt: new Date('2026-06-04T00:00:00.000Z') }]
            : [stableCustomer];
        return {
          sort() {
            return { lean: async () => rows };
          },
          lean: async () => rows,
        };
      });
      mock.method(Payment, 'aggregate', async () => [{ _id: customerId, total: 100 }]);
      mock.method(ManualReceipt, 'find', () => ({
        sort() {
          return { lean: async () => [] };
        },
        lean: async () => [],
      }));

      const mc = await monthlyCollection({ year: 2026, month: 6 });
      assert.equal(mc.success, true);
      assert.equal(custCall, 4);

      custCall = 0;
      mock.method(Payment, 'find', () => ({
        sort() {
          return {
            lean: async () => [{ _id: 'pay-1', customer: customerId, amount: '100.00', method: 'cash' }],
          };
        },
      }));
      const ledger = await overallReceipts();
      assert.equal(ledger.success, true);
      assert.equal(custCall, 4);
      assert.equal(ledger.data.customers.length, 1);
    } finally {
      harness.restore();
    }
  });

  it('previews and sends Transfer WhatsApp updates for Transfer-only standard customers and Transfer brokers', async () => {
    const harness = createStandaloneTestHarness();

    try {
      const createdLogs: Array<Record<string, any>> = [];
      const fetchedUrls: string[] = [];
      mock.method(globalThis, 'fetch', async (url: unknown) => {
        const href = String(url);
        fetchedUrls.push(href);
        if (href.includes('/api/sessions')) {
          return new Response(JSON.stringify([{ name: 'default', status: 'WORKING' }]), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ id: 'wamid.test-transfer-1' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      });
      mock.method(WhatsAppTemplate, 'find', () => ({ lean: async () => [] }));
      mock.method(Payment, 'findOne', () => ({
        sort() {
          return {
            select() {
              return { lean: async () => null };
            },
          };
        },
      }));
      mock.method(Customer, 'exists', async () => ({ _id: customerId }));
      mock.method(MessageLog, 'create', async (doc: Record<string, any>) => {
        createdLogs.push(doc);
        return { toObject: () => ({ _id: `log-${createdLogs.length}`, ...doc }) };
      });

      // Verify buildFilter for Transfer + include_brokers=true covers secondary-category standard customers
      // and brokers with Transfer, while excluding brokers without Transfer membership.
      const transferFilter = buildFilter({
        category: 'transfer',
        include_brokers: true,
        page: 1,
        page_size: 20,
      });
      const matchesTransferFilter = (doc: Record<string, any>) => {
        const and = (transferFilter.$and || []) as Array<Record<string, any>>;
        return and.every((cond) => {
          if ('deletedAt' in cond) return (doc.deletedAt ?? null) === cond.deletedAt;
          if (Array.isArray(cond.$or)) {
            return cond.$or.some((clause: Record<string, any>) => {
              if (clause.category !== undefined) return doc.category === clause.category;
              if (clause.categories !== undefined) {
                return Array.isArray(doc.categories) && doc.categories.includes(clause.categories);
              }
              if (clause['serviceDetails.broker.services'] !== undefined) {
                const svcs = doc.serviceDetails?.broker?.services;
                return Array.isArray(svcs) && svcs.includes(clause['serviceDetails.broker.services']);
              }
              return false;
            });
          }
          return true;
        });
      };

      const standardSecondaryTransfer = {
        _id: 'std-sec',
        isBroker: false,
        category: 'insurance',
        categories: ['insurance', 'transfer'],
        deletedAt: null,
      };
      const standardTransferOnly = {
        _id: customerId,
        isBroker: false,
        name: 'Kiran Transfer Only',
        contactNumber: '9876543210',
        vehicleNumber: 'GJ05TR0001',
        category: 'transfer',
        categories: ['transfer'],
        startDate: null,
        endDate: null,
        deletedAt: null,
        amountTotal: '3000.00',
        amountPaid: '1000.00',
        serviceDetails: {
          transfer: {
            buyer_name: 'Kiran Transfer Only',
            seller_name: 'Old Owner',
            rto_office: 'GJ-05 Surat',
            hpt_hpa: 'hpt',
          },
        },
      };
      const brokerWithServicesOnly = {
        _id: '550e8400-e29b-41d4-a716-446655440077',
        isBroker: true,
        brokerName: 'Mehta Broker',
        name: 'Ramesh Broker Client',
        contactNumber: '9988776655',
        vehicleNumber: 'GJ01BR1234',
        category: 'broker',
        categories: ['broker'],
        dateOfWork: new Date('2026-12-12T00:00:00.000Z'),
        startDate: new Date('2026-12-12T00:00:00.000Z'),
        endDate: null,
        deletedAt: null,
        amountTotal: '2500.00',
        amountPaid: '500.00',
        serviceDetails: {
          broker: {
            services: ['transfer', 'hpa'],
            date_of_work: '2026-12-12',
          },
        },
      };
      const brokerWithoutTransfer = {
        ...brokerWithServicesOnly,
        _id: 'broker-no-transfer',
        categories: ['hpt', 'fitness'],
        serviceDetails: { broker: { services: ['hpt', 'fitness'] } },
      };

      assert.equal(matchesTransferFilter(standardSecondaryTransfer), true);
      assert.equal(matchesTransferFilter(standardTransferOnly), true);
      assert.equal(matchesTransferFilter(brokerWithServicesOnly), true);
      assert.equal(matchesTransferFilter(brokerWithoutTransfer), false);

      const standardPreview = await previewReminder(standardTransferOnly, 'transfer');
      assert.equal(standardPreview.category, 'transfer');
      assert.equal(standardPreview.customer_name, 'Kiran Transfer Only');
      assert.equal(standardPreview.contact_number, '9876543210');
      assert.equal(standardPreview.message.includes('Vehicle Transfer Update'), true);
      assert.equal(standardPreview.message.includes('Insurance Renewal Reminder'), false);

      const standardSend = await sendReminder(standardTransferOnly, 'transfer', standardPreview.message);
      assert.equal(standardSend.logPersisted, true);
      assert.equal(createdLogs[0]?.category, 'transfer');
      assert.equal(createdLogs[0]?.messageBody, standardPreview.message);

      const brokerPreview = await previewReminder(brokerWithServicesOnly, 'transfer');
      assert.equal(brokerPreview.category, 'transfer');
      assert.equal(brokerPreview.message.includes('Vehicle Transfer Update'), true);
      assert.equal(brokerPreview.message.includes('Transfer, HPA'), true);
      assert.equal(brokerPreview.message.includes('12 Dec 2026'), true);

      const brokerSend = await sendReminder(brokerWithServicesOnly, 'transfer');
      assert.equal(brokerSend.logPersisted, true);
      assert.equal(createdLogs[1]?.category, 'transfer');

      await assert.rejects(
        previewReminder(brokerWithoutTransfer, 'transfer'),
        /not assigned to the requested category/,
      );
      assert.equal(fetchedUrls.length >= 0, true);
    } finally {
      harness.restore();
    }
  });
});
