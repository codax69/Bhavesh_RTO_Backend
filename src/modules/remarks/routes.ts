import { Router } from 'express';
import { requireAdmin } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import {
  getRemarkById,
  getRemarks,
  patchRemark,
  postRemark,
  putRemark,
  removeRemark,
} from './controller.js';
import { remarkCreateSchema, remarkPatchSchema, remarkPutSchema } from './schemas.js';

const router = Router();
router.use(requireAdmin);

router.get('/', getRemarks);
router.post('/', validate({ body: remarkCreateSchema }), postRemark);
router.get('/:id', getRemarkById);
router.put('/:id', validate({ body: remarkPutSchema }), putRemark);
router.patch('/:id', validate({ body: remarkPatchSchema }), patchRemark);
router.delete('/:id', removeRemark);

export default router;
