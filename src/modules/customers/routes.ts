import { Router } from 'express';
import { requireAdmin } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import {
  getCustomer,
  getCustomers,
  getExpiringSoon,
  getReminderPreview,
  getTrashedCustomers,
  patchCustomer,
  postCustomer,
  postRecoverCustomer,
  postRestoreCustomer,
  postSendReminder,
  putCustomer,
  removeCustomer,
  removeCustomerPermanently,
} from './controller.js';
import {
  customerCreateSchema,
  customerListQuerySchema,
  customerPatchSchema,
  customerPutSchema,
  expiringSoonQuerySchema,
  reminderPreviewQuerySchema,
  sendReminderSchema,
  trashListQuerySchema,
} from './schemas.js';

const router = Router();
router.use(requireAdmin);

// The React client always calls these URLs without a trailing slash, so the
// router is mounted at `/api/customers` and only defines `/`, `/:id`, etc.

router.get('/', validate({ query: customerListQuerySchema }), getCustomers);
router.post('/', validate({ body: customerCreateSchema }), postCustomer);
router.get('/trash', validate({ query: trashListQuerySchema }), getTrashedCustomers);
router.get('/expiring-soon', validate({ query: expiringSoonQuerySchema }), getExpiringSoon);
router.get('/:id', getCustomer);
router.put('/:id', validate({ body: customerPutSchema }), putCustomer);
router.patch('/:id', validate({ body: customerPatchSchema }), patchCustomer);
router.delete('/:id', removeCustomer);
router.post('/:id/restore', postRestoreCustomer);
router.post('/:id/recover', postRecoverCustomer);
router.delete('/:id/permanent', removeCustomerPermanently);
router.get('/:id/reminder-preview', validate({ query: reminderPreviewQuerySchema }), getReminderPreview);
router.post('/:id/send-reminder', validate({ body: sendReminderSchema }), postSendReminder);

export default router;
