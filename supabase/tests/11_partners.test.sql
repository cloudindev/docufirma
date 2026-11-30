-- Partners: server-only table, sub-account links unique per partner.
select tests.set_id('u', tests.create_user('tenant@example.com'));
select tests.set_id('v', tests.create_user('tenant2@example.com'));

select tests.as_service();
insert into public.partners (name, key_prefix, key_hash, return_hosts)
values ('noticrm', 'df_partner_ab', repeat('b', 64), '{noticrm.com}') returning tests.set_id('p', id);
update public.profiles set partner_id = tests.id('p'), partner_external_id = 'tenant-1' where id = tests.id('u');

-- One sub-account per external id and partner.
select tests.assert_raises(format(
  'update public.profiles set partner_id = %L, partner_external_id = ''tenant-1'' where id = %L',
  tests.id('p'), tests.id('v')), 'duplicate key', 'external id unique per partner');

-- Users can never read partners (keys, webhook secrets).
select tests.as_user(tests.id('u'));
select tests.assert_raises('select * from public.partners', 'permission denied', 'partners hidden');
select tests.assert_eq((select partner_external_id from public.profiles where id = tests.id('u')), 'tenant-1', 'own link visible');

-- Deleting a partner keeps the accounts (unlinked).
select tests.as_service();
delete from public.partners where id = tests.id('p');
select tests.assert((select partner_id from public.profiles where id = tests.id('u')) is null, 'unlinked on partner delete');
