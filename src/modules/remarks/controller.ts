import type { Request, Response } from 'express';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { createRemark, deleteRemark, getRemark, listRemarks, updateRemark } from './service.js';

export const getRemarks = asyncHandler(async (_req: Request, res: Response) => {
  res.json(await listRemarks());
});

export const postRemark = asyncHandler(async (req: Request, res: Response) => {
  res.status(201).json(await createRemark(req.body));
});

export const getRemarkById = asyncHandler(async (req: Request, res: Response) => {
  res.json(await getRemark(req.params.id));
});

export const putRemark = asyncHandler(async (req: Request, res: Response) => {
  res.json(await updateRemark(req.params.id, req.body));
});

export const patchRemark = asyncHandler(async (req: Request, res: Response) => {
  res.json(await updateRemark(req.params.id, req.body));
});

export const removeRemark = asyncHandler(async (req: Request, res: Response) => {
  res.json(await deleteRemark(req.params.id));
});
