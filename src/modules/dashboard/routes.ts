import { Router } from 'express';
import { requireAdmin } from '../../middleware/auth.js';
import {
  getBrokerDashboardSummary,
  getBrokerMonthlyCollection,
  getBrokerMonthlyCustomers,
  getDashboardSummary,
  getMonthlyCollection,
  getMonthlyCustomers,
} from './controller.js';

const router = Router();
router.use(requireAdmin);

router.get('/summary', getDashboardSummary);
router.get('/monthly-collection', getMonthlyCollection);
router.get('/monthly-customers', getMonthlyCustomers);
router.get('/broker-summary', getBrokerDashboardSummary);
router.get('/broker-monthly-collection', getBrokerMonthlyCollection);
router.get('/broker-monthly-customers', getBrokerMonthlyCustomers);

export default router;
