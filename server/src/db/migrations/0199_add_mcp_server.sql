CREATE TABLE "mcp_oauth_codes" (
	"id" serial PRIMARY KEY NOT NULL,
	"code_hash" varchar(64) NOT NULL,
	"user_id" integer NOT NULL,
	"client_id" text NOT NULL,
	"client_name" varchar(100) NOT NULL,
	"redirect_uri" text NOT NULL,
	"code_challenge" varchar(43) NOT NULL,
	"share_personal" boolean DEFAULT false NOT NULL,
	"library_ids" integer[],
	"lifetime_days" integer,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"api_key_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mcp_oauth_codes_code_hash_unique" UNIQUE("code_hash")
);
--> statement-breakpoint
CREATE TABLE "mcp_oauth_tokens" (
	"id" serial PRIMARY KEY NOT NULL,
	"api_key_id" integer NOT NULL,
	"kind" varchar(10) NOT NULL,
	"token_hash" varchar(64) NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mcp_oauth_tokens_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "mcp_oauth_tokens_kind_chk" CHECK ("mcp_oauth_tokens"."kind" in ('access', 'refresh'))
);
--> statement-breakpoint
ALTER TABLE "api_keys" DROP CONSTRAINT "api_keys_audience_chk";--> statement-breakpoint
ALTER TABLE "api_keys" ALTER COLUMN "token_hash" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "api_keys" ADD COLUMN "share_personal" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "api_keys" ADD COLUMN "oauth_client_id" text;--> statement-breakpoint
ALTER TABLE "mcp_oauth_codes" ADD CONSTRAINT "mcp_oauth_codes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_oauth_codes" ADD CONSTRAINT "mcp_oauth_codes_api_key_id_api_keys_id_fk" FOREIGN KEY ("api_key_id") REFERENCES "public"."api_keys"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_oauth_tokens" ADD CONSTRAINT "mcp_oauth_tokens_api_key_id_api_keys_id_fk" FOREIGN KEY ("api_key_id") REFERENCES "public"."api_keys"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mcp_oauth_codes_expires_idx" ON "mcp_oauth_codes" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "mcp_oauth_codes_user_idx" ON "mcp_oauth_codes" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "mcp_oauth_codes_api_key_idx" ON "mcp_oauth_codes" USING btree ("api_key_id");--> statement-breakpoint
CREATE INDEX "mcp_oauth_tokens_api_key_idx" ON "mcp_oauth_tokens" USING btree ("api_key_id");--> statement-breakpoint
CREATE INDEX "mcp_oauth_tokens_expires_idx" ON "mcp_oauth_tokens" USING btree ("expires_at");--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_mcp_read_only_chk" CHECK ("api_keys"."audience" <> 'mcp' or ("api_keys"."access" = 'read' and not "api_keys"."admin"));--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_share_personal_mcp_chk" CHECK (not "api_keys"."share_personal" or "api_keys"."audience" = 'mcp');--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_token_or_oauth_chk" CHECK (("api_keys"."oauth_client_id" is null) = ("api_keys"."token_hash" is not null) and ("api_keys"."oauth_client_id" is null or "api_keys"."audience" = 'mcp'));--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_audience_chk" CHECK ("api_keys"."audience" in ('api', 'opds', 'koreader', 'mcp'));