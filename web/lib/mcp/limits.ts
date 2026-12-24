// Лічильники лімітів у Upstash KV. Якщо KV недоступне — помилка, і виклик відхиляється (не пропускаємо без ліку).

import { redis } from "@/lib/redis";
import { kyivYmdFromDateTimeInput } from "@/lib/direct-kyiv-today";

const DAY_TTL = 60 * 60 * 26;

const minute = () => Math.floor(Date.now() / 60_000);
const kyivDay = () => kyivYmdFromDateTimeInput(new Date());
const clientsKey = (keyId: string) => `mcp:clients:${keyId}:${kyivDay()}`;

/** Збільшує лічильник і повертає нове значення; TTL ставиться при створенні. */
async function bump(key: string, by: number, ttl: number): Promise<number> {
  const value = Number(await redis.incrby(key, by));
  if (value === by) await redis.expire(key, ttl);
  return value;
}

export const countCall = (keyId: string) => bump(`mcp:calls:${keyId}:${minute()}`, 1, 120);
export const countWrite = (keyId: string) => bump(`mcp:writes:${keyId}:${minute()}`, 1, 120);
export const countFailedAuth = (ip: string) => bump(`mcp:authfail:${ip}:${minute()}`, 1, 120);
export const countRows = (keyId: string, rows: number) => bump(`mcp:rows:${keyId}:${kyivDay()}`, rows, DAY_TTL);

/** Скільки різних карток клієнток токен відкрив за київську добу, разом із переданими. */
export async function countClients(keyId: string, clientIds: string[]): Promise<number> {
  const key = clientsKey(keyId);
  await redis.sadd(key, ...clientIds);
  const total = Number(await redis.scard(key));
  if (total === clientIds.length) await redis.expire(key, DAY_TTL);
  return total;
}

/** Після ручного розблокування лічба за сьогодні починається заново. */
export const resetClients = (keyId: string) => redis.del(clientsKey(keyId));
