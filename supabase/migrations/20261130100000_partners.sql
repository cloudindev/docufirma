-- Partner platforms (D-042): a CRM such as noticrm manages DocuFirma sub-accounts for its own
-- customers. Each customer pays its own Pro plan and packs; the partner acts on their behalf
-- with its partner key. Partners are created by an operator (POST /api/admin/partners).

create table public.partners (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 120),
  key_prefix text not null check (char_length(key_prefix) <= 32),
  key_hash text not null unique check (key_hash ~ '^[0-9a-f]{64}$'),
  -- Hosts allowed as return URLs of checkout / billing portal links (exact host or subdomain).
  return_hosts text[] not null default '{}',
  webhook_url text check (webhook_url ~ '^https?://' and char_length(webhook_url) <= 500),
  webhook_secret text check (char_length(webhook_secret) between 20 and 100),
  webhook_last_delivery_at timestamptz,
  webhook_last_status integer,
  webhook_last_error text check (char_length(webhook_last_error) <= 300),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  revoked_at timestamptz
);

create trigger partners_updated_at before update on public.partners
  for each row execute function public.set_updated_at();

-- Server-only table: no grants to anon/authenticated.
alter table public.partners enable row level security;
revoke all on public.partners from anon, authenticated;
grant all on public.partners to service_role;

alter table public.profiles
  add column partner_id uuid references public.partners (id) on delete set null,
  add column partner_external_id text check (char_length(partner_external_id) <= 200);
create unique index profiles_partner_external_uidx
  on public.profiles (partner_id, partner_external_id)
  where partner_id is not null and partner_external_id is not null;

-- Free-form references set through the API (e.g. the CRM quote id), returned in webhooks.
alter table public.envelopes
  add column metadata jsonb not null default '{}'::jsonb
    check (jsonb_typeof(metadata) = 'object' and pg_column_size(metadata) <= 4096);

notify pgrst, 'reload schema';
