CREATE TABLE "calendar_block_events" (
	"id" text PRIMARY KEY NOT NULL,
	"target_id" text NOT NULL,
	"block_id" text NOT NULL,
	"external_event_id" text,
	"due_at" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "time_blocks" (
	"id" text PRIMARY KEY NOT NULL,
	"business_id" text NOT NULL,
	"resource_id" text,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"reason" text,
	"removed_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "calendar_connections" ADD COLUMN "access" text DEFAULT 'separate' NOT NULL;--> statement-breakpoint
ALTER TABLE "calendar_targets" ADD COLUMN "blocks_times" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "services" ADD COLUMN "assignment" text DEFAULT 'balanced' NOT NULL;--> statement-breakpoint
ALTER TABLE "services" ADD COLUMN "assignment_order" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "calendar_block_events" ADD CONSTRAINT "calendar_block_events_target_id_calendar_targets_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."calendar_targets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_block_events" ADD CONSTRAINT "calendar_block_events_block_id_time_blocks_id_fk" FOREIGN KEY ("block_id") REFERENCES "public"."time_blocks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "time_blocks" ADD CONSTRAINT "time_blocks_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "time_blocks" ADD CONSTRAINT "time_blocks_resource_id_resources_id_fk" FOREIGN KEY ("resource_id") REFERENCES "public"."resources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "calendar_block_events_target_block_idx" ON "calendar_block_events" USING btree ("target_id","block_id");--> statement-breakpoint
CREATE INDEX "calendar_block_events_block_idx" ON "calendar_block_events" USING btree ("block_id");--> statement-breakpoint
CREATE INDEX "calendar_block_events_due_idx" ON "calendar_block_events" USING btree ("due_at");--> statement-breakpoint
CREATE INDEX "time_blocks_business_starts_idx" ON "time_blocks" USING btree ("business_id","starts_at");