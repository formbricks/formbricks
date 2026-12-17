import type { TResponseCountRelation } from "@/lib/response/count-cap";

export interface ApiResponse<T = { [key: string]: unknown }> {
  data: T;
}

export interface ApiResponseWithMeta<T = { [key: string]: unknown }> extends ApiResponse<T> {
  meta?: {
    total?: number;
    /** `gte` when `total` is a lower bound because a capped count reached its cap. */
    totalRelation?: TResponseCountRelation;
    limit?: number;
    offset?: number;
  };
}

export type ApiSuccessResponse<T = { [key: string]: unknown }> = ApiResponse<T> | ApiResponseWithMeta<T>;
