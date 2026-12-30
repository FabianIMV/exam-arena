-- =============================================================================
-- Cloud & SRE Exam Arena · Supabase Schema & Idempotent Cloud Sync
-- Persistencia en la nube e idempotencia multi-dispositivo por correo + código
--
-- INSTRUCCIONES DE INSTALACIÓN / SETUP INSTRUCTIONS:
-- 1. Ve a tu proyecto en Supabase (https://supabase.com/dashboard).
-- 2. En el menú lateral izquierdo, haz clic en "SQL Editor".
-- 3. Haz clic en "New query", pega todo el contenido de este archivo y presiona "Run" (Ctrl+Enter / Cmd+Enter).
-- Sirve igual para un proyecto nuevo y para actualizar uno que ya tiene datos:
-- no borra ni modifica el progreso guardado, y se puede ejecutar más de una vez.
--
-- IN ENGLISH:
-- 1. Go to your Supabase project dashboard (https://supabase.com/dashboard).
-- 2. Open the "SQL Editor" from the left navigation panel.
-- 3. Click "New query", paste this entire script, and click "Run".
-- It works for a new project and for upgrading one that already has data: it
-- never deletes or rewrites saved progress, and it is safe to run again.
--
-- MODELO DE SEGURIDAD / SECURITY MODEL:
-- La anon key es pública, así que la tabla no se expone a la API. El único
-- acceso es sync_exam_progress(), que exige correo + código de sincronización.
-- El código lo genera el navegador y aquí solo se guarda su hash SHA-256.
-- The anon key is public, so the table is not exposed to the API. The only way
-- in is sync_exam_progress(), which requires email + sync code. The browser
-- generates the code and only its SHA-256 hash is stored here.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. TABLA PRINCIPAL: exam_arena_progress
-- Una fila por correo, con los datos de todos los exámenes en formato JSONB.
-- -----------------------------------------------------------------------------
create table if not exists public.exam_arena_progress (
  email text primary key check (char_length(trim(email)) >= 3),
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

-- Hash del código. Queda nulo en las filas anteriores a este cambio: la primera
-- sincronización con código las reclama y desde ahí solo se abren con ese código.
alter table public.exam_arena_progress add column if not exists code_hash text;

comment on table public.exam_arena_progress is
  'Progreso de estudio de Exam Arena por correo. Sin acceso directo desde la API: usar sync_exam_progress().';
comment on column public.exam_arena_progress.email is
  'Correo electrónico del usuario, normalizado en minúsculas y sin espacios.';
comment on column public.exam_arena_progress.data is
  'Mapa JSONB por appId (sre-incidents, gcp-genai-leader, az-104, aws-saa-c03...) con sessions y answers.';
comment on column public.exam_arena_progress.updated_at is
  'Marca de tiempo UTC de la última sincronización exitosa.';
comment on column public.exam_arena_progress.code_hash is
  'SHA-256 (hex) del código de sincronización. Nulo: fila aún sin reclamar.';

-- -----------------------------------------------------------------------------
-- 2. CIERRE DEL ACCESO DIRECTO
-- RLS activo y sin políticas, más privilegios revocados: anon y authenticated no
-- pueden leer, listar, escribir ni borrar filas de la tabla.
-- -----------------------------------------------------------------------------
alter table public.exam_arena_progress enable row level security;

drop policy if exists "Allow public select on exam_arena_progress" on public.exam_arena_progress;
drop policy if exists "Allow public insert on exam_arena_progress" on public.exam_arena_progress;
drop policy if exists "Allow public update on exam_arena_progress" on public.exam_arena_progress;
drop policy if exists "Allow public delete on exam_arena_progress" on public.exam_arena_progress;
drop policy if exists exam_arena_public_select on public.exam_arena_progress;
drop policy if exists exam_arena_public_insert on public.exam_arena_progress;
drop policy if exists exam_arena_public_update on public.exam_arena_progress;
drop policy if exists exam_arena_public_delete on public.exam_arena_progress;

revoke all on table public.exam_arena_progress from public, anon, authenticated;

-- La versión anterior aceptaba el correo solo, sin código.
drop function if exists public.sync_exam_progress(text, jsonb);

-- -----------------------------------------------------------------------------
-- 3. FUNCIÓN RPC ATÓMICA E IDEMPOTENTE: sync_exam_progress
-- Comprueba el código y fusiona los datos del cliente con los del servidor.
--
-- - Correo: siempre normalizado a minúsculas y sin espacios en blanco.
-- - Código: se ignoran guiones, espacios y mayúsculas. Mínimo 20 caracteres.
-- - Sesiones (sessions): unificadas por su 'id' único. Entre una finalizada y una
--   abierta se conserva la finalizada (o la de mayor timestamp endedAt).
-- - Respuestas (answers): unificadas por session || '|' || question || '|' || at.
--   Garantiza CERO duplicados sin importar cuántas veces se sincronice.
--
-- Errores que la app reconoce: exam_arena_wrong_code, exam_arena_invalid_code.
-- -----------------------------------------------------------------------------
create or replace function public.sync_exam_progress(
  p_email text,
  p_code text,
  p_client_data jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text;
  v_code text;
  v_hash text;
  v_stored_hash text;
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
  -- 1. Normalización y validación del correo y del código
  v_email := lower(trim(p_email));
  if v_email is null or char_length(v_email) < 3 then
    raise exception 'exam_arena: Dirección de correo inválida ("%")', p_email;
  end if;

  v_code := upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g'));
  if char_length(v_code) < 20 then
    raise exception 'exam_arena_invalid_code';
  end if;
  v_hash := encode(sha256(convert_to(v_code, 'UTF8')), 'hex');

  -- 2. Asegurar que p_client_data sea un objeto JSON válido
  if p_client_data is null or jsonb_typeof(p_client_data) <> 'object' then
    p_client_data := '{}'::jsonb;
  end if;

  -- 3. Crear la fila si no existe y bloquearla (FOR UPDATE) para que dos
  --    dispositivos no se pisen. Una fila sin código queda con el de esta llamada.
  insert into public.exam_arena_progress (email, data, code_hash)
  values (v_email, '{}'::jsonb, v_hash)
  on conflict (email) do nothing;

  select coalesce(data, '{}'::jsonb), code_hash
  into v_server_data, v_stored_hash
  from public.exam_arena_progress
  where email = v_email
  for update;

  if v_stored_hash is not null and v_stored_hash <> v_hash then
    raise exception 'exam_arena_wrong_code';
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

  -- 6. Guardar el resultado
  update public.exam_arena_progress
  set data = v_merged,
      code_hash = v_hash,
      updated_at = now()
  where email = v_email;

  -- 7. Devolver el JSON consolidado completo al cliente
  return v_merged;
end;
$$;

comment on function public.sync_exam_progress(text, text, jsonb) is
  'Sincroniza y fusiona de forma atómica e idempotente el progreso, previa comprobación de correo + código.';

revoke all on function public.sync_exam_progress(text, text, jsonb) from public;
grant execute on function public.sync_exam_progress(text, text, jsonb) to anon, authenticated;

commit;

-- Que la API de Supabase vea la función nueva de inmediato.
notify pgrst, 'reload schema';

-- -----------------------------------------------------------------------------
-- SI ALGUIEN PIERDE SU CÓDIGO / LOST CODE (solo el dueño del proyecto, desde el SQL Editor):
-- deja la fila sin código y la próxima sincronización con ese correo la reclama.
--   update public.exam_arena_progress set code_hash = null where email = '<correo>';
-- -----------------------------------------------------------------------------
