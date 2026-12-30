-- =============================================================================
-- Exam Arena · Vuelta atrás del código de sincronización
--
-- Restaura la función anterior, que pide solo el correo, para que funcione la
-- versión previa de la app. No toca el progreso guardado y deja la tabla cerrada:
-- la app nunca necesitó leerla directamente. Mientras esté aplicado, quien sepa
-- un correo puede ver y agregar progreso en esa fila, igual que antes.
--
-- Para volver al código de sincronización, ejecuta otra vez schema.sql.
-- =============================================================================

begin;

drop function if exists public.sync_exam_progress(text, text, jsonb);

create or replace function public.sync_exam_progress(
  p_email text,
  p_client_data jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text;
  v_server_data jsonb;
  v_app_keys text[];
  app_id text;
  v_srv_app jsonb;
  v_cli_app jsonb;
  v_merged_sessions jsonb;
  v_merged_answers jsonb;
  v_app_obj jsonb;
  v_merged jsonb := '{}'::jsonb;
begin
  -- 1. Normalización y validación estricta del correo
  v_email := lower(trim(p_email));
  if v_email is null or char_length(v_email) < 3 then
    raise exception 'exam_arena: Dirección de correo inválida ("%")', p_email;
  end if;

  -- 2. Asegurar que p_client_data sea un objeto JSON válido
  if p_client_data is null or jsonb_typeof(p_client_data) <> 'object' then
    p_client_data := '{}'::jsonb;
  end if;

  -- 3. Bloqueo pesimista de fila (FOR UPDATE) para prevenir carreras en sincronizaciones concurrentes
  select data into v_server_data
  from public.exam_arena_progress
  where email = v_email
  for update;

  if not found or v_server_data is null then
    v_server_data := '{}'::jsonb;
  end if;

  -- 4. Obtener la unión de todos los appIds presentes en servidor o cliente
  select coalesce(array_agg(distinct k), array[]::text[])
  into v_app_keys
  from (
    select jsonb_object_keys(v_server_data) as k
    union
    select jsonb_object_keys(p_client_data) as k
  ) t;

  -- 5. Si hay exámenes, fusionar cada uno según las reglas de idempotencia
  if array_length(v_app_keys, 1) is not null then
    foreach app_id in array v_app_keys loop
      v_srv_app := coalesce(v_server_data->app_id, '{}'::jsonb);
      v_cli_app := coalesce(p_client_data->app_id, '{}'::jsonb);

      -- Fusión de SESIONES por id único:
      -- Si existe en ambos lados, prioriza la versión que tenga endedAt no nulo.
      -- Si ambas tienen endedAt, conserva el mayor valor numérico de endedAt.
      with all_sessions as (
        select s from jsonb_array_elements(
          case when jsonb_typeof(v_srv_app->'sessions') = 'array' then v_srv_app->'sessions' else '[]'::jsonb end
        ) s
        union all
        select s from jsonb_array_elements(
          case when jsonb_typeof(v_cli_app->'sessions') = 'array' then v_cli_app->'sessions' else '[]'::jsonb end
        ) s
      ),
      ranked_sessions as (
        select s,
               row_number() over (
                 partition by (s->>'id')
                 order by
                   case when s->>'endedAt' is not null and s->>'endedAt' <> 'null' then 1 else 0 end desc,
                   coalesce((s->>'endedAt')::numeric, 0) desc,
                   coalesce((s->>'startedAt')::numeric, 0) desc
               ) as rn
        from all_sessions
        where (s->>'id') is not null
      )
      select coalesce(jsonb_agg(s order by coalesce((s->>'startedAt')::numeric, 0) asc), '[]'::jsonb)
      into v_merged_sessions
      from ranked_sessions
      where rn = 1;

      -- Fusión de RESPUESTAS por clave única (session + '|' + question + '|' + at):
      -- Deduplica de forma absoluta preservando el orden cronológico original.
      with all_answers as (
        select a from jsonb_array_elements(
          case when jsonb_typeof(v_srv_app->'answers') = 'array' then v_srv_app->'answers' else '[]'::jsonb end
        ) a
        union all
        select a from jsonb_array_elements(
          case when jsonb_typeof(v_cli_app->'answers') = 'array' then v_cli_app->'answers' else '[]'::jsonb end
        ) a
      ),
      ranked_answers as (
        select a,
               row_number() over (
                 partition by coalesce(a->>'session', '') || '|' || coalesce(a->>'question', '') || '|' || coalesce(a->>'at', '')
               ) as rn
        from all_answers
        where (a->>'question') is not null
      )
      select coalesce(jsonb_agg(a order by coalesce((a->>'at')::numeric, 0) asc), '[]'::jsonb)
      into v_merged_answers
      from ranked_answers
      where rn = 1;

      -- Construir el objeto consolidado para este appId
      v_app_obj := jsonb_build_object(
        'schema', coalesce((v_cli_app->>'schema')::int, (v_srv_app->>'schema')::int, 1),
        'appId', coalesce(v_cli_app->>'appId', v_srv_app->>'appId', app_id),
        'sessions', coalesce(v_merged_sessions, '[]'::jsonb),
        'answers', coalesce(v_merged_answers, '[]'::jsonb)
      );

      -- Incorporar al payload final combinado
      v_merged := jsonb_set(v_merged, array[app_id], v_app_obj, true);
    end loop;
  end if;

  -- 6. Upsert atómico en la tabla exam_arena_progress
  insert into public.exam_arena_progress (email, data, updated_at)
  values (v_email, v_merged, now())
  on conflict (email) do update
  set data = excluded.data,
      updated_at = now();

  -- 7. Devolver el JSON consolidado completo al cliente
  return v_merged;
end;
$$;

revoke all on function public.sync_exam_progress(text, jsonb) from public;
grant execute on function public.sync_exam_progress(text, jsonb) to anon, authenticated;

commit;

notify pgrst, 'reload schema';
