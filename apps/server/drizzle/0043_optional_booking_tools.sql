CREATE TABLE "appointment_confirmations" (
	"id" text PRIMARY KEY NOT NULL,
	"business_id" text NOT NULL,
	"appointment_id" text NOT NULL,
	"delivery_id" text,
	"provider" text NOT NULL,
	"phone_number_id" text NOT NULL,
	"customer_phone" text NOT NULL,
	"outbound_message_id" text,
	"token" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"response_button_id" text,
	"response_title" text,
	"inbound_message_id" text,
	"responded_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "form_settings" (
	"business_id" text PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "form_submissions" (
	"id" text PRIMARY KEY NOT NULL,
	"business_id" text NOT NULL,
	"appointment_id" text NOT NULL,
	"template_id" text,
	"template_name" text NOT NULL,
	"version" integer NOT NULL,
	"consent_version" integer NOT NULL,
	"definition" jsonb NOT NULL,
	"answers" jsonb,
	"consent_accepted_at" timestamp with time zone,
	"submitted_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "form_template_services" (
	"service_id" text PRIMARY KEY NOT NULL,
	"template_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "form_templates" (
	"id" text PRIMARY KEY NOT NULL,
	"business_id" text NOT NULL,
	"name" text NOT NULL,
	"timing" text NOT NULL,
	"definition" jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"consent_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "membership_grants" (
	"id" text PRIMARY KEY NOT NULL,
	"business_id" text NOT NULL,
	"membership_id" text NOT NULL,
	"kind" text NOT NULL,
	"sessions" integer NOT NULL,
	"amount" bigint NOT NULL,
	"valid_until" date,
	"sale_id" text,
	"note" text,
	"created_by" text,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "membership_redemptions" (
	"id" text PRIMARY KEY NOT NULL,
	"business_id" text NOT NULL,
	"membership_id" text NOT NULL,
	"customer_id" text NOT NULL,
	"appointment_id" text,
	"sale_id" text,
	"sessions" integer DEFAULT 1 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"note" text,
	"redeemed_by" text,
	"voided_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "memberships" (
	"id" text PRIMARY KEY NOT NULL,
	"business_id" text NOT NULL,
	"customer_id" text NOT NULL,
	"service_id" text,
	"service_name" text NOT NULL,
	"name" text NOT NULL,
	"sessions_total" integer NOT NULL,
	"price_amount" bigint NOT NULL,
	"valid_from" date,
	"valid_until" date,
	"note" text,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "menu_items" (
	"id" text PRIMARY KEY NOT NULL,
	"business_id" text NOT NULL,
	"section" text NOT NULL,
	"product_id" text,
	"service_id" text,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"photo" text NOT NULL,
	"price_amount" bigint,
	"available" boolean NOT NULL,
	"position" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "menu_settings" (
	"business_id" text PRIMARY KEY NOT NULL,
	"published" boolean DEFAULT false NOT NULL,
	"reservations" boolean DEFAULT false NOT NULL,
	"duration_min" integer DEFAULT 90 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payment_accounts" (
	"id" text PRIMARY KEY NOT NULL,
	"business_id" text NOT NULL,
	"provider" text NOT NULL,
	"encrypted_credentials" text,
	"account_id" text NOT NULL,
	"account_name" text,
	"test_mode" boolean NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"disconnected_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "restaurant_bookings" (
	"id" text PRIMARY KEY NOT NULL,
	"table_id" text NOT NULL,
	"party" integer NOT NULL,
	"name" text NOT NULL,
	"phone" text NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"cancelled_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "restaurant_tables" (
	"id" text PRIMARY KEY NOT NULL,
	"business_id" text NOT NULL,
	"location_id" text NOT NULL,
	"name" text NOT NULL,
	"capacity" integer NOT NULL,
	"kind" text DEFAULT 'table' NOT NULL,
	"active" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE TABLE "waiting_entries" (
	"id" text PRIMARY KEY NOT NULL,
	"business_id" text NOT NULL,
	"location_id" text NOT NULL,
	"customer_id" text NOT NULL,
	"service_id" text NOT NULL,
	"date" date NOT NULL,
	"earliest" text NOT NULL,
	"latest" text NOT NULL,
	"walk_in" boolean NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "whatsapp_business_settings" (
	"business_id" text PRIMARY KEY NOT NULL,
	"provider" text DEFAULT 'inherit' NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "whatsapp_install_settings" (
	"id" text PRIMARY KEY NOT NULL,
	"default_provider" text DEFAULT 'meta' NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "whatsapp_kapso_connections" (
	"id" text PRIMARY KEY NOT NULL,
	"business_id" text,
	"kapso_customer_id" text,
	"setup_link_id" text,
	"setup_link_url" text,
	"phone_number_id" text DEFAULT '' NOT NULL,
	"waba_id" text,
	"encrypted_api_key" text,
	"encrypted_webhook_secret" text,
	"status" text DEFAULT 'disconnected' NOT NULL,
	"phone_number" text,
	"display_name" text,
	"quality_rating" text,
	"last_error" text,
	"last_connected_at" timestamp with time zone,
	"webhook_registered_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "appointments" ADD COLUMN "online_tip" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "businesses" ADD COLUMN "waiting_list_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "businesses" ADD COLUMN "menu_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "businesses" ADD COLUMN "memberships_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "businesses" ADD COLUMN "online_tips_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "locations" ADD COLUMN "google_review_url" text;--> statement-breakpoint
ALTER TABLE "locations" ADD COLUMN "survey_alert_at" integer;--> statement-breakpoint
ALTER TABLE "online_payments" ADD COLUMN "provider" text DEFAULT 'mercadopago' NOT NULL;--> statement-breakpoint
ALTER TABLE "online_payments" ADD COLUMN "account_id" text;--> statement-breakpoint
ALTER TABLE "online_payments" ADD COLUMN "transaction_id" text;--> statement-breakpoint
ALTER TABLE "online_payments" ADD COLUMN "declined" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "online_payments" ADD COLUMN "received_amount" bigint;--> statement-breakpoint
ALTER TABLE "online_payments" ADD COLUMN "qr_image" text;--> statement-breakpoint
ALTER TABLE "online_payments" ADD COLUMN "breb_key" text;--> statement-breakpoint
ALTER TABLE "online_payments" ADD COLUMN "unresolved_reason" text;--> statement-breakpoint
ALTER TABLE "online_payments" ADD COLUMN "resolution" text;--> statement-breakpoint
ALTER TABLE "online_payments" ADD COLUMN "resolution_note" text;--> statement-breakpoint
ALTER TABLE "online_payments" ADD COLUMN "resolved_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "online_payments" ADD COLUMN "resolved_by" text;--> statement-breakpoint
ALTER TABLE "sale_items" ADD COLUMN "membership_id" text;--> statement-breakpoint
ALTER TABLE "sale_payments" ADD COLUMN "membership_id" text;--> statement-breakpoint
ALTER TABLE "surveys" ADD COLUMN "needs_follow_up" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "surveys" ADD COLUMN "resolved_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "surveys" ADD COLUMN "resolution" text;--> statement-breakpoint
ALTER TABLE "appointment_confirmations" ADD CONSTRAINT "appointment_confirmations_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointment_confirmations" ADD CONSTRAINT "appointment_confirmations_appointment_id_appointments_id_fk" FOREIGN KEY ("appointment_id") REFERENCES "public"."appointments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointment_confirmations" ADD CONSTRAINT "appointment_confirmations_delivery_id_automation_deliveries_id_fk" FOREIGN KEY ("delivery_id") REFERENCES "public"."automation_deliveries"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "form_settings" ADD CONSTRAINT "form_settings_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "form_submissions" ADD CONSTRAINT "form_submissions_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "form_submissions" ADD CONSTRAINT "form_submissions_appointment_id_appointments_id_fk" FOREIGN KEY ("appointment_id") REFERENCES "public"."appointments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "form_submissions" ADD CONSTRAINT "form_submissions_template_id_form_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."form_templates"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "form_template_services" ADD CONSTRAINT "form_template_services_service_id_services_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."services"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "form_template_services" ADD CONSTRAINT "form_template_services_template_id_form_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."form_templates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "form_templates" ADD CONSTRAINT "form_templates_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "membership_grants" ADD CONSTRAINT "membership_grants_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "membership_grants" ADD CONSTRAINT "membership_grants_membership_id_memberships_id_fk" FOREIGN KEY ("membership_id") REFERENCES "public"."memberships"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "membership_grants" ADD CONSTRAINT "membership_grants_sale_id_sales_id_fk" FOREIGN KEY ("sale_id") REFERENCES "public"."sales"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "membership_grants" ADD CONSTRAINT "membership_grants_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "membership_redemptions" ADD CONSTRAINT "membership_redemptions_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "membership_redemptions" ADD CONSTRAINT "membership_redemptions_membership_id_memberships_id_fk" FOREIGN KEY ("membership_id") REFERENCES "public"."memberships"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "membership_redemptions" ADD CONSTRAINT "membership_redemptions_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "membership_redemptions" ADD CONSTRAINT "membership_redemptions_appointment_id_appointments_id_fk" FOREIGN KEY ("appointment_id") REFERENCES "public"."appointments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "membership_redemptions" ADD CONSTRAINT "membership_redemptions_sale_id_sales_id_fk" FOREIGN KEY ("sale_id") REFERENCES "public"."sales"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "membership_redemptions" ADD CONSTRAINT "membership_redemptions_redeemed_by_users_id_fk" FOREIGN KEY ("redeemed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_service_id_services_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."services"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "menu_items" ADD CONSTRAINT "menu_items_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "menu_items" ADD CONSTRAINT "menu_items_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "menu_items" ADD CONSTRAINT "menu_items_service_id_services_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."services"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "menu_settings" ADD CONSTRAINT "menu_settings_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_accounts" ADD CONSTRAINT "payment_accounts_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "restaurant_bookings" ADD CONSTRAINT "restaurant_bookings_table_id_restaurant_tables_id_fk" FOREIGN KEY ("table_id") REFERENCES "public"."restaurant_tables"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "restaurant_tables" ADD CONSTRAINT "restaurant_tables_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "restaurant_tables" ADD CONSTRAINT "restaurant_tables_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waiting_entries" ADD CONSTRAINT "waiting_entries_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waiting_entries" ADD CONSTRAINT "waiting_entries_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waiting_entries" ADD CONSTRAINT "waiting_entries_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waiting_entries" ADD CONSTRAINT "waiting_entries_service_id_services_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."services"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_business_settings" ADD CONSTRAINT "whatsapp_business_settings_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_kapso_connections" ADD CONSTRAINT "whatsapp_kapso_connections_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "appointment_confirmations_token_idx" ON "appointment_confirmations" USING btree ("token");--> statement-breakpoint
CREATE INDEX "appointment_confirmations_appointment_idx" ON "appointment_confirmations" USING btree ("business_id","appointment_id");--> statement-breakpoint
CREATE INDEX "appointment_confirmations_outbound_idx" ON "appointment_confirmations" USING btree ("outbound_message_id");--> statement-breakpoint
CREATE INDEX "appointment_confirmations_phone_idx" ON "appointment_confirmations" USING btree ("phone_number_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "form_submissions_appointment_idx" ON "form_submissions" USING btree ("appointment_id");--> statement-breakpoint
CREATE INDEX "form_submissions_business_idx" ON "form_submissions" USING btree ("business_id","created_at");--> statement-breakpoint
CREATE INDEX "form_template_services_template_idx" ON "form_template_services" USING btree ("template_id");--> statement-breakpoint
CREATE INDEX "form_templates_business_idx" ON "form_templates" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "membership_grants_membership_idx" ON "membership_grants" USING btree ("membership_id");--> statement-breakpoint
CREATE INDEX "membership_grants_sale_idx" ON "membership_grants" USING btree ("sale_id");--> statement-breakpoint
CREATE INDEX "membership_redemptions_membership_idx" ON "membership_redemptions" USING btree ("membership_id");--> statement-breakpoint
CREATE INDEX "membership_redemptions_sale_idx" ON "membership_redemptions" USING btree ("sale_id");--> statement-breakpoint
CREATE UNIQUE INDEX "membership_redemptions_appointment_active_idx" ON "membership_redemptions" USING btree ("appointment_id") WHERE "membership_redemptions"."appointment_id" is not null and "membership_redemptions"."status" = 'active';--> statement-breakpoint
CREATE INDEX "memberships_business_idx" ON "memberships" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "memberships_business_customer_idx" ON "memberships" USING btree ("business_id","customer_id");--> statement-breakpoint
CREATE INDEX "menu_items_business_idx" ON "menu_items" USING btree ("business_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "payment_accounts_business_provider_idx" ON "payment_accounts" USING btree ("business_id","provider") WHERE "payment_accounts"."disconnected_at" is null;--> statement-breakpoint
CREATE INDEX "restaurant_booking_start_idx" ON "restaurant_bookings" USING btree ("table_id","starts_at");--> statement-breakpoint
CREATE UNIQUE INDEX "restaurant_table_name_idx" ON "restaurant_tables" USING btree ("location_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "waiting_entries_unique" ON "waiting_entries" USING btree ("business_id","date","customer_id","service_id","location_id");--> statement-breakpoint
CREATE UNIQUE INDEX "whatsapp_kapso_connections_business_idx" ON "whatsapp_kapso_connections" USING btree ("business_id");--> statement-breakpoint
ALTER TABLE "online_payments" ADD CONSTRAINT "online_payments_account_id_payment_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."payment_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "online_payments" ADD CONSTRAINT "online_payments_resolved_by_users_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_items" ADD CONSTRAINT "sale_items_membership_id_memberships_id_fk" FOREIGN KEY ("membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_payments" ADD CONSTRAINT "sale_payments_membership_id_memberships_id_fk" FOREIGN KEY ("membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "online_payments_account_idx" ON "online_payments" USING btree ("account_id");