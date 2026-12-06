/**
 * Cardinality caps on a submitted response, per the ENG-1652 input policy. They bound the create and
 * update inputs, one request at a time: the stored schemas (`ZResponseData`, `ZResponseVariables`,
 * `ZResponseTtc`) stay unbounded, so rows written before the caps still parse.
 *
 * They are generous caps set well above what surveys hold, not limits a survey can reach by design: only
 * v3 survey writes cap a survey's size (1,000 blocks, 200 hidden fields, 100 variables), and the editor
 * and v1 survey writes do not. `data` and `ttc` have one key per answered element or hidden field, so
 * 2,000 keys covers a survey at the v3 limits with one element per block; the largest survey in
 * production has 31 blocks. A multi-select answer holds one entry per choice and a matrix one per row,
 * both far under 1,000. `variables` has one key per survey variable. The entry budget counts the whole
 * `data` map — its keys plus every array item and matrix row — so 2,000 answers can still carry 8,000
 * selections between them.
 */

export const MAX_RESPONSE_DATA_KEYS = 2_000;
export const MAX_RESPONSE_DATA_VALUES = 1_000;
export const MAX_RESPONSE_DATA_ENTRIES = 10_000;
export const MAX_RESPONSE_VARIABLE_KEYS = 500;
