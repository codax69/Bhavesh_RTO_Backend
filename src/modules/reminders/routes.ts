import { Router } from 'express';
import { requireAdmin } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { deleteTemplate, getTemplates, putTemplate } from './controller.js';
import { updateWhatsAppTemplateSchema } from './schemas.js';

const router = Router();
router.use(requireAdmin);

router.get('/templates', getTemplates);
router.put('/templates/:key', validate({ body: updateWhatsAppTemplateSchema }), putTemplate);
router.delete('/templates/:key', deleteTemplate);

export default router;
