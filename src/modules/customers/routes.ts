import { Router } from 'express';
import { requireAdmin } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import {
  getCustomer,
  getCustomers,
  getExpiringSoon,
  patchCustomer,
  postCustomer,
  postSendReminder,
  putCustomer,
  removeCustomer,
} from './controller.js';
import {
  customerCreateSchema,
  customerListQuerySchema,
  customerPatchSchema,
  customerPutSchema,
  expiringSoonQuerySchema,
  sendReminderSchema,
} from './schemas.js';

const router = Router();
router.use(requireAdmin);

// The React client always calls these URLs without a trailing slash, so the
// router is mounted at `/api/customers` and only defines `/`, `/:id`, etc.

router.get('/', validate({ query: customerListQuerySchema }), getCustomers);
router.post('/', validate({ body: customerCreateSchema }), postCustomer);
router.get('/expiring-soon', validate({ query: expiringSoonQuerySchema }), getExpiringSoon);
router.get('/:id', getCustomer);
router.put('/:id', validate({ body: customerPutSchema }), putCustomer);
router.patch('/:id', validate({ body: customerPatchSchema }), patchCustomer);
router.delete('/:id', removeCustomer);
router.post('/:id/send-reminder', validate({ body: sendReminderSchema }), postSendReminder);

export default router;
