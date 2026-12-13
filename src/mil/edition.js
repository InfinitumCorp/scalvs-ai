// SPDX-License-Identifier: Apache-2.0
// SCALVS.ai MIL edition. Staff drafts for commander approval. Not an order.

export const SCHEMA = 'scalvs-mil/1';
export const EDITION_ID = 'scalvs-mil';
export const EDITION_NAME = 'SCALVS.ai MIL';
export const CLASSIFICATION = 'UNCLASSIFIED';
export const LICENSE = 'Apache-2.0';
export const BANNER = 'DRAFT — FOR COMMANDER APPROVAL. NOT AN ORDER.';
export const REFUSAL_BANNER = 'REFUSED — NOT A STAFF DRAFT. NOT AN ORDER.';
export const NOT_AN_ORDER = 'This draft is not an order. The commander decides.';
export const PRODUCT_KINDS = ['coa', 'logistics', 'intel'];
export const AGENT_IDS = {
  coa: 'scalvs-mil-coa',
  logistics: 'scalvs-mil-logistics',
  intel: 'scalvs-mil-intel',
  policy: 'scalvs-mil-policy',
};
export const MAX_PRODUCTS = 200;
export const MAX_AUDIT = 500;
