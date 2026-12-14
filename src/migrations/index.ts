import * as migration_20261014_130325_initial from './20261014_130325_initial';
import * as migration_20261029_142211_orders_product_line from './20261029_142211_orders_product_line';
import * as migration_20261213_153632_customers_payments_shipments from './20261213_153632_customers_payments_shipments';
import * as migration_20261213_172611_orders_monthly_amount from './20261213_172611_orders_monthly_amount';
import * as migration_20261213_174530_coupons from './20261213_174530_coupons';
import * as migration_20261213_181803_payments_invoice_flags from './20261213_181803_payments_invoice_flags';
import * as migration_20261213_190037_audit_fixes from './20261213_190037_audit_fixes';
import * as migration_20261214_072837_account_login from './20261214_072837_account_login';
import * as migration_20261214_134710_newsletter from './20261214_134710_newsletter';
import * as migration_20261214_143347_newsletter_existing from './20261214_143347_newsletter_existing';
import * as migration_20261214_161237_customer_type from './20261214_161237_customer_type';

export const migrations = [
  {
    up: migration_20261014_130325_initial.up,
    down: migration_20261014_130325_initial.down,
    name: '20261014_130325_initial',
  },
  {
    up: migration_20261029_142211_orders_product_line.up,
    down: migration_20261029_142211_orders_product_line.down,
    name: '20261029_142211_orders_product_line',
  },
  {
    up: migration_20261213_153632_customers_payments_shipments.up,
    down: migration_20261213_153632_customers_payments_shipments.down,
    name: '20261213_153632_customers_payments_shipments',
  },
  {
    up: migration_20261213_172611_orders_monthly_amount.up,
    down: migration_20261213_172611_orders_monthly_amount.down,
    name: '20261213_172611_orders_monthly_amount',
  },
  {
    up: migration_20261213_174530_coupons.up,
    down: migration_20261213_174530_coupons.down,
    name: '20261213_174530_coupons',
  },
  {
    up: migration_20261213_181803_payments_invoice_flags.up,
    down: migration_20261213_181803_payments_invoice_flags.down,
    name: '20261213_181803_payments_invoice_flags',
  },
  {
    up: migration_20261213_190037_audit_fixes.up,
    down: migration_20261213_190037_audit_fixes.down,
    name: '20261213_190037_audit_fixes',
  },
  {
    up: migration_20261214_072837_account_login.up,
    down: migration_20261214_072837_account_login.down,
    name: '20261214_072837_account_login',
  },
  {
    up: migration_20261214_134710_newsletter.up,
    down: migration_20261214_134710_newsletter.down,
    name: '20261214_134710_newsletter',
  },
  {
    up: migration_20261214_143347_newsletter_existing.up,
    down: migration_20261214_143347_newsletter_existing.down,
    name: '20261214_143347_newsletter_existing',
  },
  {
    up: migration_20261214_161237_customer_type.up,
    down: migration_20261214_161237_customer_type.down,
    name: '20261214_161237_customer_type',
  },
];
