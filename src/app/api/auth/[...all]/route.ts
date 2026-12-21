import { toNextJsHandler } from "better-auth/next-js";
import { getBetterAuth } from "@/lib/auth/better-auth";

const handler = toNextJsHandler((request: Request) =>
  getBetterAuth().handler(request),
);

export const GET = handler.GET;
export const POST = handler.POST;
export const PATCH = handler.PATCH;
export const PUT = handler.PUT;
export const DELETE = handler.DELETE;
