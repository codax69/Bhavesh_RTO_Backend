import type { Request, Response } from 'express';
import { asyncHandler } from '../../utils/asyncHandler.js';
import {
  brokerDashboardSummary,
  brokerMonthlyCollection,
  brokerMonthlyCustomers,
  dashboardSummary,
  monthlyCollection,
  monthlyCustomers,
  parseYearMonth,
} from './service.js';

export const getDashboardSummary = asyncHandler(async (_req: Request, res: Response) => {
  res.json(await dashboardSummary());
});

export const getMonthlyCollection = asyncHandler(async (req: Request, res: Response) => {
  res.json(await monthlyCollection(parseYearMonth(req)));
});

export const getMonthlyCustomers = asyncHandler(async (req: Request, res: Response) => {
  res.json(await monthlyCustomers(parseYearMonth(req)));
});

export const getBrokerDashboardSummary = asyncHandler(async (_req: Request, res: Response) => {
  res.json(await brokerDashboardSummary());
});

export const getBrokerMonthlyCollection = asyncHandler(async (req: Request, res: Response) => {
  res.json(await brokerMonthlyCollection(parseYearMonth(req)));
});

export const getBrokerMonthlyCustomers = asyncHandler(async (req: Request, res: Response) => {
  res.json(await brokerMonthlyCustomers(parseYearMonth(req)));
});
