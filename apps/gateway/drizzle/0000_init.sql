CREATE EXTENSION IF NOT EXISTS vector;--> statement-breakpoint
CREATE TABLE "admin_users" (
	"id" uuid PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"password_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_login_at" timestamp with time zone,
	CONSTRAINT "admin_users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "api_keys" (
	"id" uuid PRIMARY KEY NOT NULL,
	"team_id" uuid NOT NULL,
	"name" text NOT NULL,
	"prefix" text NOT NULL,
	"key_hash" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"allowed_routes" text[] DEFAULT '{}'::text[] NOT NULL,
	"rpm_limit" integer,
	"tpm_limit" integer,
	"daily_budget_micro" bigint,
	"monthly_budget_micro" bigint,
	"pii_mode" text DEFAULT 'mask' NOT NULL,
	"cache_mode" text DEFAULT 'semantic' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "api_keys_keyHash_unique" UNIQUE("key_hash")
);
--> statement-breakpoint
CREATE TABLE "provider_health_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"provider_name" text NOT NULL,
	"state" text NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "provider_models" (
	"id" uuid PRIMARY KEY NOT NULL,
	"provider_id" uuid NOT NULL,
	"upstream_model" text NOT NULL,
	"input_price_micro_per_mtok" bigint DEFAULT 0 NOT NULL,
	"output_price_micro_per_mtok" bigint DEFAULT 0 NOT NULL,
	"context_window" integer,
	"supports_streaming" boolean DEFAULT true NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE TABLE "providers" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"base_url" text NOT NULL,
	"api_key_ref" text,
	"enabled" boolean DEFAULT true NOT NULL,
	"timeout_ms" integer DEFAULT 30000 NOT NULL,
	"ttft_timeout_ms" integer DEFAULT 4000 NOT NULL,
	"max_concurrency" integer DEFAULT 64 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "providers_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"api_key_id" uuid NOT NULL,
	"team_id" uuid NOT NULL,
	"route_alias" text NOT NULL,
	"provider_name" text,
	"upstream_model" text,
	"status" text NOT NULL,
	"error_code" text,
	"http_status" integer NOT NULL,
	"stream" boolean NOT NULL,
	"cache" text DEFAULT 'none' NOT NULL,
	"cache_similarity" real,
	"prompt_tokens" integer DEFAULT 0 NOT NULL,
	"completion_tokens" integer DEFAULT 0 NOT NULL,
	"tokens_estimated" boolean DEFAULT false NOT NULL,
	"cost_micro" bigint DEFAULT 0 NOT NULL,
	"saved_micro" bigint DEFAULT 0 NOT NULL,
	"latency_ms" real NOT NULL,
	"ttft_ms" real,
	"upstream_ms" real,
	"overhead_ms" real NOT NULL,
	"timings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"failover" boolean DEFAULT false NOT NULL,
	"pii_masked_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "route_targets" (
	"route_id" uuid NOT NULL,
	"provider_model_id" uuid NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"weight" integer DEFAULT 1 NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	CONSTRAINT "route_targets_route_id_provider_model_id_pk" PRIMARY KEY("route_id","provider_model_id")
);
--> statement-breakpoint
CREATE TABLE "routes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"alias" text NOT NULL,
	"strategy" text DEFAULT 'priority' NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"cacheable" boolean DEFAULT true NOT NULL,
	"global_cache" boolean DEFAULT false NOT NULL,
	"semantic_threshold" real,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "routes_alias_unique" UNIQUE("alias")
);
--> statement-breakpoint
CREATE TABLE "semantic_cache" (
	"id" uuid PRIMARY KEY NOT NULL,
	"namespace" text NOT NULL,
	"route_alias" text NOT NULL,
	"context_hash" text NOT NULL,
	"query_text" text NOT NULL,
	"embedding" vector(384) NOT NULL,
	"response_json" jsonb NOT NULL,
	"prompt_tokens" integer NOT NULL,
	"completion_tokens" integer NOT NULL,
	"cost_micro" bigint NOT NULL,
	"hits" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"last_hit_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "teams" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"rpm_limit" integer,
	"tpm_limit" integer,
	"daily_budget_micro" bigint,
	"monthly_budget_micro" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "teams_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "usage_daily" (
	"day" date NOT NULL,
	"team_id" uuid NOT NULL,
	"api_key_id" uuid NOT NULL,
	"route_alias" text NOT NULL,
	"provider_name" text DEFAULT '' NOT NULL,
	"requests" integer DEFAULT 0 NOT NULL,
	"errors" integer DEFAULT 0 NOT NULL,
	"cache_hits_exact" integer DEFAULT 0 NOT NULL,
	"cache_hits_semantic" integer DEFAULT 0 NOT NULL,
	"prompt_tokens" bigint DEFAULT 0 NOT NULL,
	"completion_tokens" bigint DEFAULT 0 NOT NULL,
	"cost_micro" bigint DEFAULT 0 NOT NULL,
	"saved_micro" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "usage_daily_day_api_key_id_route_alias_provider_name_pk" PRIMARY KEY("day","api_key_id","route_alias","provider_name")
);
--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_models" ADD CONSTRAINT "provider_models_provider_id_providers_id_fk" FOREIGN KEY ("provider_id") REFERENCES "public"."providers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "route_targets" ADD CONSTRAINT "route_targets_route_id_routes_id_fk" FOREIGN KEY ("route_id") REFERENCES "public"."routes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "route_targets" ADD CONSTRAINT "route_targets_provider_model_id_provider_models_id_fk" FOREIGN KEY ("provider_model_id") REFERENCES "public"."provider_models"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "api_keys_team_id_index" ON "api_keys" USING btree ("team_id");--> statement-breakpoint
CREATE INDEX "provider_health_events_provider_name_created_at_index" ON "provider_health_events" USING btree ("provider_name","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_models_provider_id_upstream_model_index" ON "provider_models" USING btree ("provider_id","upstream_model");--> statement-breakpoint
CREATE INDEX "requests_created_at_index" ON "requests" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "requests_api_key_id_created_at_index" ON "requests" USING btree ("api_key_id","created_at");--> statement-breakpoint
CREATE INDEX "requests_team_id_created_at_index" ON "requests" USING btree ("team_id","created_at");--> statement-breakpoint
CREATE INDEX "requests_provider_name_created_at_index" ON "requests" USING btree ("provider_name","created_at");--> statement-breakpoint
CREATE INDEX "semantic_cache_embedding_idx" ON "semantic_cache" USING hnsw ("embedding" vector_cosine_ops) WITH (m=16,ef_construction=64);--> statement-breakpoint
CREATE INDEX "semantic_cache_namespace_route_alias_context_hash_index" ON "semantic_cache" USING btree ("namespace","route_alias","context_hash");--> statement-breakpoint
CREATE INDEX "semantic_cache_expires_at_index" ON "semantic_cache" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "usage_daily_team_id_day_index" ON "usage_daily" USING btree ("team_id","day");