/* =============================================================================
   Cloud & SRE Exam Arena · assets/js/cloud-sync.js
   Persistencia en la nube (Supabase RPC) e idempotencia por correo + código
   Compatible con @fabianimv/study-tracker (SRE, GCP, Azure, AWS).
   ============================================================================= */

(function (window, document) {
  'use strict';

  /* ---------- 1. Configuración por defecto ---------- */
  // Si se configuran aquí, aplican automáticamente como respaldo cuando localStorage esté vacío.
  var DEFAULT_SUPABASE_URL = 'https://cvzcjrhxifecieeefdpq.supabase.co';
  var DEFAULT_SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImN2emNqcmh4aWZlY2llZWVmZHBxIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODQ5MTUzNDYsImV4cCI6MjEwMDQ5MTM0Nn0.05a_l0G6rx-YbxZElo80k16lYb1YW2L0z7ZngpB1W78';

  var EXAM_IDS = [
    'claude-architect',
    'claude-developer',
    'claude-associate',
    'harness-engineering',
    'databricks-genai',
    'databricks-de',
    'nvidia-genl',
    'k8s-cka',
    'prometheus-pca',
    'mongodb-atlas-admin',
    'mongodb-dev',
    'k8s-kcna',
    'terraform-003',
    'sre-incidents',
    'kafka-confluent',
    'gcp-genai-leader',
    'az-104',
    'aws-saa-c03'
  ];

  // Claves en localStorage
  var STORAGE_KEYS = {
    EMAIL: 'exam-arena-user-email',
    URL: 'exam-arena-supabase-url',
    KEY: 'exam-arena-supabase-key',
    CODE: 'exam-arena-sync-code',
    CODE_STATE: 'exam-arena-sync-code-state',
    LAST_SYNC: 'exam-arena-last-sync'
  };

  /* ---------- 2. Script SQL embebido para copiar en 1 clic ---------- */
  // Copia exacta de supabase/schema.sql. Si cambias uno, cambia el otro.
  var SUPABASE_SCHEMA_SQL = [
    '-- =============================================================================',
    '-- Cloud & SRE Exam Arena · Supabase Schema & Idempotent Cloud Sync',
    '-- Persistencia en la nube e idempotencia multi-dispositivo por correo + código',
    '--',
    '-- INSTRUCCIONES DE INSTALACIÓN / SETUP INSTRUCTIONS:',
    '-- 1. Ve a tu proyecto en Supabase (https://supabase.com/dashboard).',
    '-- 2. En el menú lateral izquierdo, haz clic en "SQL Editor".',
    '-- 3. Haz clic en "New query", pega todo el contenido de este archivo y presiona "Run" (Ctrl+Enter / Cmd+Enter).',
    '-- Sirve igual para un proyecto nuevo y para actualizar uno que ya tiene datos:',
    '-- no borra ni modifica el progreso guardado, y se puede ejecutar más de una vez.',
    '--',
    '-- IN ENGLISH:',
    '-- 1. Go to your Supabase project dashboard (https://supabase.com/dashboard).',
    '-- 2. Open the "SQL Editor" from the left navigation panel.',
    '-- 3. Click "New query", paste this entire script, and click "Run".',
    '-- It works for a new project and for upgrading one that already has data: it',
    '-- never deletes or rewrites saved progress, and it is safe to run again.',
    '--',
    '-- MODELO DE SEGURIDAD / SECURITY MODEL:',
    '-- La anon key es pública, así que la tabla no se expone a la API. El único',
    '-- acceso es sync_exam_progress(), que exige correo + código de sincronización.',
    '-- El código lo genera el navegador y aquí solo se guarda su hash SHA-256.',
    '-- The anon key is public, so the table is not exposed to the API. The only way',
    '-- in is sync_exam_progress(), which requires email + sync code. The browser',
    '-- generates the code and only its SHA-256 hash is stored here.',
    '-- =============================================================================',
    '',
    'begin;',
    '',
    '-- -----------------------------------------------------------------------------',
    '-- 1. TABLA PRINCIPAL: exam_arena_progress',
    '-- Una fila por correo, con los datos de todos los exámenes en formato JSONB.',
    '-- -----------------------------------------------------------------------------',
    'create table if not exists public.exam_arena_progress (',
    '  email text primary key check (char_length(trim(email)) >= 3),',
    '  data jsonb not null default \'{}\'::jsonb,',
    '  updated_at timestamptz not null default now()',
    ');',
    '',
    '-- Hash del código. Queda nulo en las filas anteriores a este cambio: la primera',
    '-- sincronización con código las reclama y desde ahí solo se abren con ese código.',
    'alter table public.exam_arena_progress add column if not exists code_hash text;',
    '',
    'comment on table public.exam_arena_progress is',
    '  \'Progreso de estudio de Exam Arena por correo. Sin acceso directo desde la API: usar sync_exam_progress().\';',
    'comment on column public.exam_arena_progress.email is',
    '  \'Correo electrónico del usuario, normalizado en minúsculas y sin espacios.\';',
    'comment on column public.exam_arena_progress.data is',
    '  \'Mapa JSONB por appId (sre-incidents, gcp-genai-leader, az-104, aws-saa-c03...) con sessions y answers.\';',
    'comment on column public.exam_arena_progress.updated_at is',
    '  \'Marca de tiempo UTC de la última sincronización exitosa.\';',
    'comment on column public.exam_arena_progress.code_hash is',
    '  \'SHA-256 (hex) del código de sincronización. Nulo: fila aún sin reclamar.\';',
    '',
    '-- -----------------------------------------------------------------------------',
    '-- 2. CIERRE DEL ACCESO DIRECTO',
    '-- RLS activo y sin políticas, más privilegios revocados: anon y authenticated no',
    '-- pueden leer, listar, escribir ni borrar filas de la tabla.',
    '-- -----------------------------------------------------------------------------',
    'alter table public.exam_arena_progress enable row level security;',
    '',
    'drop policy if exists "Allow public select on exam_arena_progress" on public.exam_arena_progress;',
    'drop policy if exists "Allow public insert on exam_arena_progress" on public.exam_arena_progress;',
    'drop policy if exists "Allow public update on exam_arena_progress" on public.exam_arena_progress;',
    'drop policy if exists "Allow public delete on exam_arena_progress" on public.exam_arena_progress;',
    'drop policy if exists exam_arena_public_select on public.exam_arena_progress;',
    'drop policy if exists exam_arena_public_insert on public.exam_arena_progress;',
    'drop policy if exists exam_arena_public_update on public.exam_arena_progress;',
    'drop policy if exists exam_arena_public_delete on public.exam_arena_progress;',
    '',
    'revoke all on table public.exam_arena_progress from public, anon, authenticated;',
    '',
    '-- La versión anterior aceptaba el correo solo, sin código.',
    'drop function if exists public.sync_exam_progress(text, jsonb);',
    '',
    '-- -----------------------------------------------------------------------------',
    '-- 3. FUNCIÓN RPC ATÓMICA E IDEMPOTENTE: sync_exam_progress',
    '-- Comprueba el código y fusiona los datos del cliente con los del servidor.',
    '--',
    '-- - Correo: siempre normalizado a minúsculas y sin espacios en blanco.',
    '-- - Código: se ignoran guiones, espacios y mayúsculas. Mínimo 20 caracteres.',
    '-- - Sesiones (sessions): unificadas por su \'id\' único. Entre una finalizada y una',
    '--   abierta se conserva la finalizada (o la de mayor timestamp endedAt).',
    '-- - Respuestas (answers): unificadas por session || \'|\' || question || \'|\' || at.',
    '--   Garantiza CERO duplicados sin importar cuántas veces se sincronice.',
    '--',
    '-- Errores que la app reconoce: exam_arena_wrong_code, exam_arena_invalid_code.',
    '-- -----------------------------------------------------------------------------',
    'create or replace function public.sync_exam_progress(',
    '  p_email text,',
    '  p_code text,',
    '  p_client_data jsonb',
    ')',
    'returns jsonb',
    'language plpgsql',
    'security definer',
    'set search_path = \'\'',
    'as $$',
    'declare',
    '  v_email text;',
    '  v_code text;',
    '  v_hash text;',
    '  v_stored_hash text;',
    '  v_server_data jsonb;',
    '  v_app_keys text[];',
    '  app_id text;',
    '  v_srv_app jsonb;',
    '  v_cli_app jsonb;',
    '  v_merged_sessions jsonb;',
    '  v_merged_answers jsonb;',
    '  v_app_obj jsonb;',
    '  v_merged jsonb := \'{}\'::jsonb;',
    'begin',
    '  -- 1. Normalización y validación del correo y del código',
    '  v_email := lower(trim(p_email));',
    '  if v_email is null or char_length(v_email) < 3 then',
    '    raise exception \'exam_arena: Dirección de correo inválida ("%")\', p_email;',
    '  end if;',
    '',
    '  v_code := upper(regexp_replace(coalesce(p_code, \'\'), \'[^A-Za-z0-9]\', \'\', \'g\'));',
    '  if char_length(v_code) < 20 then',
    '    raise exception \'exam_arena_invalid_code\';',
    '  end if;',
    '  v_hash := encode(sha256(convert_to(v_code, \'UTF8\')), \'hex\');',
    '',
    '  -- 2. Asegurar que p_client_data sea un objeto JSON válido',
    '  if p_client_data is null or jsonb_typeof(p_client_data) <> \'object\' then',
    '    p_client_data := \'{}\'::jsonb;',
    '  end if;',
    '',
    '  -- 3. Crear la fila si no existe y bloquearla (FOR UPDATE) para que dos',
    '  --    dispositivos no se pisen. Una fila sin código queda con el de esta llamada.',
    '  insert into public.exam_arena_progress (email, data, code_hash)',
    '  values (v_email, \'{}\'::jsonb, v_hash)',
    '  on conflict (email) do nothing;',
    '',
    '  select coalesce(data, \'{}\'::jsonb), code_hash',
    '  into v_server_data, v_stored_hash',
    '  from public.exam_arena_progress',
    '  where email = v_email',
    '  for update;',
    '',
    '  if v_stored_hash is not null and v_stored_hash <> v_hash then',
    '    raise exception \'exam_arena_wrong_code\';',
    '  end if;',
    '',
    '  -- 4. Obtener la unión de todos los appIds presentes en servidor o cliente',
    '  select coalesce(array_agg(distinct k), array[]::text[])',
    '  into v_app_keys',
    '  from (',
    '    select jsonb_object_keys(v_server_data) as k',
    '    union',
    '    select jsonb_object_keys(p_client_data) as k',
    '  ) t;',
    '',
    '  -- 5. Si hay exámenes, fusionar cada uno según las reglas de idempotencia',
    '  if array_length(v_app_keys, 1) is not null then',
    '    foreach app_id in array v_app_keys loop',
    '      v_srv_app := coalesce(v_server_data->app_id, \'{}\'::jsonb);',
    '      v_cli_app := coalesce(p_client_data->app_id, \'{}\'::jsonb);',
    '',
    '      -- Fusión de SESIONES por id único:',
    '      -- Si existe en ambos lados, prioriza la versión que tenga endedAt no nulo.',
    '      -- Si ambas tienen endedAt, conserva el mayor valor numérico de endedAt.',
    '      with all_sessions as (',
    '        select s from jsonb_array_elements(',
    '          case when jsonb_typeof(v_srv_app->\'sessions\') = \'array\' then v_srv_app->\'sessions\' else \'[]\'::jsonb end',
    '        ) s',
    '        union all',
    '        select s from jsonb_array_elements(',
    '          case when jsonb_typeof(v_cli_app->\'sessions\') = \'array\' then v_cli_app->\'sessions\' else \'[]\'::jsonb end',
    '        ) s',
    '      ),',
    '      ranked_sessions as (',
    '        select s,',
    '               row_number() over (',
    '                 partition by (s->>\'id\')',
    '                 order by',
    '                   case when s->>\'endedAt\' is not null and s->>\'endedAt\' <> \'null\' then 1 else 0 end desc,',
    '                   coalesce((s->>\'endedAt\')::numeric, 0) desc,',
    '                   coalesce((s->>\'startedAt\')::numeric, 0) desc',
    '               ) as rn',
    '        from all_sessions',
    '        where (s->>\'id\') is not null',
    '      )',
    '      select coalesce(jsonb_agg(s order by coalesce((s->>\'startedAt\')::numeric, 0) asc), \'[]\'::jsonb)',
    '      into v_merged_sessions',
    '      from ranked_sessions',
    '      where rn = 1;',
    '',
    '      -- Fusión de RESPUESTAS por clave única (session + \'|\' + question + \'|\' + at):',
    '      -- Deduplica de forma absoluta preservando el orden cronológico original.',
    '      with all_answers as (',
    '        select a from jsonb_array_elements(',
    '          case when jsonb_typeof(v_srv_app->\'answers\') = \'array\' then v_srv_app->\'answers\' else \'[]\'::jsonb end',
    '        ) a',
    '        union all',
    '        select a from jsonb_array_elements(',
    '          case when jsonb_typeof(v_cli_app->\'answers\') = \'array\' then v_cli_app->\'answers\' else \'[]\'::jsonb end',
    '        ) a',
    '      ),',
    '      ranked_answers as (',
    '        select a,',
    '               row_number() over (',
    '                 partition by coalesce(a->>\'session\', \'\') || \'|\' || coalesce(a->>\'question\', \'\') || \'|\' || coalesce(a->>\'at\', \'\')',
    '               ) as rn',
    '        from all_answers',
    '        where (a->>\'question\') is not null',
    '      )',
    '      select coalesce(jsonb_agg(a order by coalesce((a->>\'at\')::numeric, 0) asc), \'[]\'::jsonb)',
    '      into v_merged_answers',
    '      from ranked_answers',
    '      where rn = 1;',
    '',
    '      -- Construir el objeto consolidado para este appId',
    '      v_app_obj := jsonb_build_object(',
    '        \'schema\', coalesce((v_cli_app->>\'schema\')::int, (v_srv_app->>\'schema\')::int, 1),',
    '        \'appId\', coalesce(v_cli_app->>\'appId\', v_srv_app->>\'appId\', app_id),',
    '        \'sessions\', coalesce(v_merged_sessions, \'[]\'::jsonb),',
    '        \'answers\', coalesce(v_merged_answers, \'[]\'::jsonb)',
    '      );',
    '',
    '      -- Incorporar al payload final combinado',
    '      v_merged := jsonb_set(v_merged, array[app_id], v_app_obj, true);',
    '    end loop;',
    '  end if;',
    '',
    '  -- 6. Guardar el resultado',
    '  update public.exam_arena_progress',
    '  set data = v_merged,',
    '      code_hash = v_hash,',
    '      updated_at = now()',
    '  where email = v_email;',
    '',
    '  -- 7. Devolver el JSON consolidado completo al cliente',
    '  return v_merged;',
    'end;',
    '$$;',
    '',
    'comment on function public.sync_exam_progress(text, text, jsonb) is',
    '  \'Sincroniza y fusiona de forma atómica e idempotente el progreso, previa comprobación de correo + código.\';',
    '',
    'revoke all on function public.sync_exam_progress(text, text, jsonb) from public;',
    'grant execute on function public.sync_exam_progress(text, text, jsonb) to anon, authenticated;',
    '',
    'commit;',
    '',
    '-- Que la API de Supabase vea la función nueva de inmediato.',
    'notify pgrst, \'reload schema\';',
    '',
    '-- -----------------------------------------------------------------------------',
    '-- SI ALGUIEN PIERDE SU CÓDIGO / LOST CODE (solo el dueño del proyecto, desde el SQL Editor):',
    '-- deja la fila sin código y la próxima sincronización con ese correo la reclama.',
    '--   update public.exam_arena_progress set code_hash = null where email = \'<correo>\';',
    '-- -----------------------------------------------------------------------------'
  ].join('\n');

  /* ---------- 3. Estado interno ---------- */
  var registeredTrackers = {};
  var onRemoteDataMergedCallback = null;
  var currentStatus = 'unconfigured'; // 'unconfigured' | 'idle' | 'syncing' | 'synced' | 'error' | 'table_missing' | 'code_needed'
  var lastErrorMessage = '';
  var suppressAutoSync = false;
  var syncDebounceTimer = null;
  var isSyncInProgress = false;

  /* ---------- 4. Getters y Setters de credenciales ---------- */
  function normalizeEmail(email) {
    if (!email || typeof email !== 'string') return '';
    return email.trim().toLowerCase();
  }

  function getEmail() {
    try {
      return normalizeEmail(localStorage.getItem(STORAGE_KEYS.EMAIL) || '');
    } catch (e) {
      return '';
    }
  }

  function setEmail(email) {
    var clean = normalizeEmail(email);
    if (clean !== getEmail()) clearCode(); // El código pertenece a un correo
    try {
      if (clean) {
        localStorage.setItem(STORAGE_KEYS.EMAIL, clean);
      } else {
        localStorage.removeItem(STORAGE_KEYS.EMAIL);
      }
    } catch (e) {}
    updateSyncButtonUI();
    return clean;
  }

  /* ---------- Código de sincronización ----------
     El correo solo no protege nada: cualquiera puede escribirlo. El primer
     dispositivo genera un código y el servidor lo exige desde entonces. Estados:
       'new'       generado aquí, aún sin confirmar por el servidor
       'unseen'    confirmado, pero la persona todavía no lo ha visto
       'ok'        confirmado y visto (o escrito por la persona)
       'needed'    el servidor pide otro código; no se reintenta hasta que lo escriban */
  var CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 símbolos, sin I, O, 0 ni 1
  var CODE_LENGTH = 20;

  function isSpanish() {
    return !!(window.ExamI18n && window.ExamI18n.getLang && window.ExamI18n.getLang() === 'es');
  }

  function escapeHtml(text) {
    return String(text == null ? '' : text)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function normalizeCode(code) {
    return String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  }

  function formatCode(code) {
    return normalizeCode(code).replace(/(.{5})(?=.)/g, '$1-');
  }

  function readStored(key) {
    try { return localStorage.getItem(key) || ''; } catch (e) { return ''; }
  }

  function getCode() { return normalizeCode(readStored(STORAGE_KEYS.CODE)); }
  function getCodeState() { return readStored(STORAGE_KEYS.CODE_STATE); }

  function storeCode(code, state) {
    try {
      if (code) localStorage.setItem(STORAGE_KEYS.CODE, formatCode(code));
      else localStorage.removeItem(STORAGE_KEYS.CODE);
      if (state) localStorage.setItem(STORAGE_KEYS.CODE_STATE, state);
      else localStorage.removeItem(STORAGE_KEYS.CODE_STATE);
    } catch (e) {}
    // Si el navegador no guardó el código, usarlo dejaría la fila cerrada sin llave.
    return getCode() === normalizeCode(code);
  }

  function clearCode() { storeCode('', ''); }

  function generateCode() {
    var bytes = new Uint8Array(CODE_LENGTH);
    window.crypto.getRandomValues(bytes);
    var out = '';
    for (var i = 0; i < bytes.length; i++) out += CODE_ALPHABET[bytes[i] & 31];
    return out;
  }

  function getUrl() {
    var url = '';
    try {
      url = localStorage.getItem(STORAGE_KEYS.URL) || DEFAULT_SUPABASE_URL || '';
    } catch (e) {
      url = DEFAULT_SUPABASE_URL || '';
    }
    return String(url).trim().replace(/\/+$/, '');
  }

  function setUrl(url) {
    var clean = String(url || '').trim().replace(/\/+$/, '');
    try {
      if (clean) {
        localStorage.setItem(STORAGE_KEYS.URL, clean);
      } else {
        localStorage.removeItem(STORAGE_KEYS.URL);
      }
    } catch (e) {}
    return clean;
  }

  function getKey() {
    if (DEFAULT_SUPABASE_URL && DEFAULT_SUPABASE_ANON_KEY && getUrl() === DEFAULT_SUPABASE_URL) {
      try { localStorage.removeItem(STORAGE_KEYS.KEY); } catch (e) {}
      return String(DEFAULT_SUPABASE_ANON_KEY).trim();
    }
    var key = '';
    try {
      key = localStorage.getItem(STORAGE_KEYS.KEY) || DEFAULT_SUPABASE_ANON_KEY || '';
    } catch (e) {
      key = DEFAULT_SUPABASE_ANON_KEY || '';
    }
    return String(key).trim();
  }

  function setKey(key) {
    var clean = String(key || '').trim();
    try {
      if (clean) {
        localStorage.setItem(STORAGE_KEYS.KEY, clean);
      } else {
        localStorage.removeItem(STORAGE_KEYS.KEY);
      }
    } catch (e) {}
    return clean;
  }

  function getLastSync() {
    try {
      return localStorage.getItem(STORAGE_KEYS.LAST_SYNC) || null;
    } catch (e) {
      return null;
    }
  }

  function setLastSync(isoString) {
    try {
      localStorage.setItem(STORAGE_KEYS.LAST_SYNC, isoString || new Date().toISOString());
    } catch (e) {}
  }

  function isConfigured() {
    return !!(getEmail() && getUrl() && getKey());
  }

  function disconnect() {
    try {
      localStorage.removeItem(STORAGE_KEYS.EMAIL);
      localStorage.removeItem(STORAGE_KEYS.URL);
      localStorage.removeItem(STORAGE_KEYS.KEY);
      localStorage.removeItem(STORAGE_KEYS.LAST_SYNC);
    } catch (e) {}
    clearCode();
    currentStatus = 'unconfigured';
    lastErrorMessage = '';
    updateSyncButtonUI();
  }

  /* ---------- 5. Interceptación y Registro de StudyTrackers ---------- */
  function attachTrackerListener(appId, tracker) {
    if (!tracker || typeof tracker.onChange !== 'function') return;
    if (tracker.__examCloudSyncListening) return;
    tracker.__examCloudSyncListening = true;

    tracker.onChange(function () {
      if (suppressAutoSync) return;
      if (!isConfigured()) return;
      scheduleDebouncedSync(1200);
    });
  }

  function getTracker(appId) {
    if (registeredTrackers[appId]) return registeredTrackers[appId];
    if (window.StudyTracker && typeof window.StudyTracker.create === 'function') {
      var tr = window.StudyTracker.create({ appId: appId });
      registeredTrackers[appId] = tr;
      attachTrackerListener(appId, tr);
      return tr;
    }
    return null;
  }

  // Interceptar window.StudyTracker.create para registrar automáticamente instancias de app.js
  (function hookStudyTrackerCreate() {
    if (window.StudyTracker && typeof window.StudyTracker.create === 'function') {
      var origCreate = window.StudyTracker.create;
      if (!origCreate.__examCloudHooked) {
        window.StudyTracker.create = function (opts) {
          var tr = origCreate.apply(this, arguments);
          if (opts && opts.appId) {
            registeredTrackers[opts.appId] = tr;
            attachTrackerListener(opts.appId, tr);
          }
          return tr;
        };
        window.StudyTracker.create.__examCloudHooked = true;
      }
    }
  })();

  function registerTrackers(trackersMap, onRemoteDataMerged) {
    if (trackersMap && typeof trackersMap === 'object') {
      Object.keys(trackersMap).forEach(function (appId) {
        registeredTrackers[appId] = trackersMap[appId];
        attachTrackerListener(appId, trackersMap[appId]);
      });
    }
    if (typeof onRemoteDataMerged === 'function') {
      onRemoteDataMergedCallback = onRemoteDataMerged;
    }
  }

  /* ---------- 6. Estadísticas consolidadas ---------- */
  function getSyncStats() {
    var totalAnswers = 0;
    var totalSessions = 0;
    var breakdown = {};

    EXAM_IDS.forEach(function (appId) {
      var answersCount = 0;
      var sessionsCount = 0;
      var tr = registeredTrackers[appId];
      if (tr && typeof tr.exportData === 'function') {
        var d = tr.exportData();
        answersCount = (d && d.answers) ? d.answers.length : 0;
        sessionsCount = (d && d.sessions) ? d.sessions.length : 0;
      } else {
        try {
          var raw = localStorage.getItem('study-tracker:' + appId);
          if (raw) {
            var parsed = JSON.parse(raw);
            answersCount = (parsed && parsed.answers) ? parsed.answers.length : 0;
            sessionsCount = (parsed && parsed.sessions) ? parsed.sessions.length : 0;
          }
        } catch (e) {}
      }
      totalAnswers += answersCount;
      totalSessions += sessionsCount;
      breakdown[appId] = { answers: answersCount, sessions: sessionsCount };
    });

    return {
      totalAnswers: totalAnswers,
      totalSessions: totalSessions,
      breakdown: breakdown,
      lastSync: getLastSync()
    };
  }

  /* ---------- 7. Algoritmo de Fusión Idempotente en Cliente ---------- */
  /**
   * mergeAppData(localData, remoteData, appId)
   *
   * Idempotencia garantizada:
   * 1. sessions: se unifican por 'id'. Si la versión remota ya terminó (endedAt != null)
   *    y la local sigue abierta (endedAt == null), actualiza el localStorage de study-tracker:<appId>
   *    para cerrar la sesión también en este dispositivo.
   * 2. answers: delega a tracker.importData(remote, 'merge') que en @fabianimv/study-tracker
   *    deduplica exactamente por `session + '|' + question + '|' + at`.
   * Devuelve la cantidad de cambios nuevos introducidos (nuevas respuestas o sesiones actualizadas).
   */
  function mergeAppData(localData, remoteData, appId) {
    if (!remoteData || typeof remoteData !== 'object') return 0;
    if (!Array.isArray(remoteData.sessions) && !Array.isArray(remoteData.answers)) return 0;

    var tracker = getTracker(appId);
    var storeKey = 'study-tracker:' + appId;

    // 1. Obtener datos locales actuales si no fueron pasados
    if (!localData || !Array.isArray(localData.sessions) || !Array.isArray(localData.answers)) {
      if (tracker && typeof tracker.exportData === 'function') {
        try { localData = tracker.exportData(); } catch (e) { localData = null; }
      }
      if (!localData) {
        try {
          var rawLocal = localStorage.getItem(storeKey);
          localData = rawLocal ? JSON.parse(rawLocal) : { schema: 1, appId: appId, sessions: [], answers: [] };
        } catch (e) {
          localData = { schema: 1, appId: appId, sessions: [], answers: [] };
        }
      }
    }

    var localSessions = Array.isArray(localData.sessions) ? localData.sessions : [];
    var remoteSessions = Array.isArray(remoteData.sessions) ? remoteData.sessions : [];
    var sessionMap = {};
    var sessionsUpdated = false;

    localSessions.forEach(function (s) {
      if (s && s.id) {
        sessionMap[s.id] = Object.assign({}, s);
      }
    });

    // Unificación de sesiones por id:
    remoteSessions.forEach(function (rs) {
      if (!rs || !rs.id) return;
      var ls = sessionMap[rs.id];
      if (!ls) {
        sessionMap[rs.id] = Object.assign({}, rs);
        sessionsUpdated = true;
      } else {
        var remoteEnded = rs.endedAt != null && rs.endedAt !== 'null';
        var localEnded = ls.endedAt != null && ls.endedAt !== 'null';
        if ((remoteEnded && !localEnded) || (remoteEnded && localEnded && Number(rs.endedAt) > Number(ls.endedAt))) {
          ls.endedAt = rs.endedAt;
          if (rs.reason) ls.reason = rs.reason;
          if (rs.meta) ls.meta = Object.assign({}, ls.meta || {}, rs.meta);
          sessionsUpdated = true;
        }
      }
    });

    // Si hubo sesiones que se cerraron o agregaron remotamente, actualizar localStorage
    if (sessionsUpdated) {
      try {
        var rawNow = localStorage.getItem(storeKey);
        var cur = rawNow ? JSON.parse(rawNow) : { schema: 1, appId: appId, sessions: [], answers: [] };
        cur.sessions = Object.keys(sessionMap).map(function (k) { return sessionMap[k]; });
        localStorage.setItem(storeKey, JSON.stringify(cur));
      } catch (e) {
        console.warn('ExamCloudSync: error guardando sesiones unificadas en localStorage (' + appId + ')', e);
      }
    }

    // 2. Importar respuestas a través del tracker oficial (deduplica por session|question|at)
    var addedAnswers = 0;
    if (tracker && typeof tracker.importData === 'function') {
      try {
        var payloadToImport = {
          schema: 1,
          appId: appId,
          sessions: Object.keys(sessionMap).map(function (k) { return sessionMap[k]; }),
          answers: Array.isArray(remoteData.answers) ? remoteData.answers : []
        };
        addedAnswers = tracker.importData(payloadToImport, 'merge');
      } catch (e) {
        console.warn('ExamCloudSync: fallo tracker.importData en ' + appId + ':', e);
      }
    } else {
      // Fallback manual en caso de que StudyTracker no esté cargado en memoria
      try {
        var rawObj = localStorage.getItem(storeKey);
        var fallbackData = rawObj ? JSON.parse(rawObj) : { schema: 1, appId: appId, sessions: [], answers: [] };
        fallbackData.sessions = Object.keys(sessionMap).map(function (k) { return sessionMap[k]; });
        if (!Array.isArray(fallbackData.answers)) fallbackData.answers = [];

        var answerIndex = {};
        fallbackData.answers.forEach(function (a) {
          answerIndex[(a.session || '') + '|' + (a.question || '') + '|' + (a.at || '')] = 1;
        });

        if (Array.isArray(remoteData.answers)) {
          remoteData.answers.forEach(function (ra) {
            var k = (ra.session || '') + '|' + (ra.question || '') + '|' + (ra.at || '');
            if (!answerIndex[k]) {
              answerIndex[k] = 1;
              fallbackData.answers.push(ra);
              addedAnswers++;
            }
          });
        }
        localStorage.setItem(storeKey, JSON.stringify(fallbackData));
      } catch (err) {
        console.warn('ExamCloudSync: fallback manual falló para ' + appId, err);
      }
    }

    return addedAnswers + (sessionsUpdated ? 1 : 0);
  }

  /* ---------- 8. Sincronización Bidireccional (syncNow) ---------- */
  function syncNow(opts) {
    opts = opts || {};
    var email = getEmail();
    var url = getUrl();
    var key = getKey();

    if (!email || !url || !key) {
      currentStatus = 'unconfigured';
      lastErrorMessage = 'Configura tu correo y credenciales de Supabase para activar la sincronización.';
      updateSyncButtonUI();
      return Promise.resolve({ status: 'unconfigured', reason: lastErrorMessage });
    }

    if (isSyncInProgress) {
      return Promise.resolve({ status: 'in_progress', reason: 'Ya hay una sincronización en curso.' });
    }

    if (getCodeState() === 'needed') {
      return Promise.resolve(askForCode());
    }

    // El código se guarda antes de enviarlo: si la respuesta se pierde en el
    // camino, el siguiente intento usa el mismo y la fila no queda sin llave.
    var code = getCode();
    if (!code) {
      code = generateCode();
      if (!storeCode(code, 'new')) {
        currentStatus = 'error';
        lastErrorMessage = isSpanish()
          ? 'Este navegador no permite guardar datos, así que no se puede activar la nube.'
          : 'This browser does not allow saving data, so cloud sync cannot be enabled.';
        updateSyncButtonUI();
        return Promise.resolve({ status: 'error', error: lastErrorMessage });
      }
    }

    isSyncInProgress = true;
    currentStatus = 'syncing';
    lastErrorMessage = '';
    updateSyncButtonUI();

    // 1. Recolectar exportData() de todos los trackers
    var clientPayload = {};
    EXAM_IDS.forEach(function (appId) {
      var tr = getTracker(appId);
      if (tr && typeof tr.exportData === 'function') {
        try {
          clientPayload[appId] = tr.exportData();
        } catch (e) {
          clientPayload[appId] = { schema: 1, appId: appId, sessions: [], answers: [] };
        }
      } else {
        try {
          var raw = localStorage.getItem('study-tracker:' + appId);
          clientPayload[appId] = raw ? JSON.parse(raw) : { schema: 1, appId: appId, sessions: [], answers: [] };
        } catch (e) {
          clientPayload[appId] = { schema: 1, appId: appId, sessions: [], answers: [] };
        }
      }
    });

    var rpcUrl = url + '/rest/v1/rpc/sync_exam_progress';
    var headers = {
      'apikey': key,
      'Authorization': 'Bearer ' + key,
      'Content-Type': 'application/json'
    };

    return fetch(rpcUrl, {
      method: 'POST',
      headers: headers,
      body: JSON.stringify({
        p_email: email,
        p_code: code,
        p_client_data: clientPayload
      })
    })
      .then(function (res) {
        if (res.ok) {
          return res.json().then(function (mergedData) {
            return { ok: true, source: 'rpc', data: mergedData };
          });
        }

        return res.text().then(function (txt) {
          throw new Error('Supabase RPC Error (' + res.status + '): ' + txt);
        });
      })
      .then(function (result) {
        var mergedData = result.data || {};
        var totalNewItems = 0;
        // Solo si nadie lo cambió mientras la llamada estaba en curso
        if (getCode() === code && getCodeState() !== 'unseen') {
          storeCode(code, getCodeState() === 'new' ? 'unseen' : 'ok');
        }

        suppressAutoSync = true;
        try {
          EXAM_IDS.forEach(function (appId) {
            var remoteApp = mergedData[appId];
            if (!remoteApp) return;
            var changes = mergeAppData(clientPayload[appId], remoteApp, appId);
            if (changes > 0) totalNewItems += changes;
          });
        } finally {
          setTimeout(function () {
            suppressAutoSync = false;
          }, 600);
        }

        var nowIso = new Date().toISOString();
        setLastSync(nowIso);
        currentStatus = 'synced';
        lastErrorMessage = '';
        isSyncInProgress = false;
        updateSyncButtonUI();

        // Si llegaron datos nuevos de otro dispositivo, notificar y actualizar vistas seguras
        if (totalNewItems > 0) {
          if (typeof onRemoteDataMergedCallback === 'function') {
            try { onRemoteDataMergedCallback({ newAnswers: totalNewItems }); } catch (e) {}
          }
          try {
            window.dispatchEvent(new CustomEvent('exam-arena:cloud-synced', {
              detail: { newAnswers: totalNewItems, timestamp: nowIso }
            }));
          } catch (e) {}

          // Si el usuario está viendo el hub (#examenes) o progreso (#progreso), refrescar suavemente
          var hash = (window.location.hash || '').replace(/^#/, '');
          if (hash === 'examenes' || hash.indexOf('/progreso') !== -1) {
            try {
              window.dispatchEvent(new HashChangeEvent('hashchange'));
            } catch (e) {}
          }
        }

        return {
          status: 'synced',
          newItems: totalNewItems,
          lastSync: nowIso,
          source: result.source
        };
      })
      .catch(function (err) {
        isSyncInProgress = false;
        var msg = err && err.message ? err.message : String(err);

        if (msg.indexOf('exam_arena_wrong_code') !== -1 || msg.indexOf('exam_arena_invalid_code') !== -1) {
          isSyncInProgress = false;
          if (getCode() === code) storeCode('', 'needed');
          return askForCode();
        } else if (msg.indexOf('PGRST202') !== -1 || msg.indexOf('exam_arena_progress') !== -1 || msg.indexOf('PGRST204') !== -1 || msg.indexOf('relation') !== -1) {
          currentStatus = 'table_missing';
          lastErrorMessage = isSpanish()
            ? 'Falta crear o actualizar la función de sincronización en Supabase. Abre la configuración, copia el script SQL y ejecútalo.'
            : 'The sync function is missing or outdated in Supabase. Open the settings, copy the SQL script and run it.';
        } else if (msg.indexOf('Failed to fetch') !== -1 || !navigator.onLine) {
          currentStatus = 'error';
          lastErrorMessage = 'Sin conexión a internet o la URL de Supabase es inaccesible.';
        } else if (msg.indexOf('JWT') !== -1 || msg.indexOf('API key') !== -1 || msg.indexOf('401') !== -1) {
          currentStatus = 'error';
          lastErrorMessage = 'Credenciales de Supabase no válidas (revisa tu Anon Key y URL). Detalle: ' + msg;
        } else {
          currentStatus = 'error';
          lastErrorMessage = msg;
        }

        updateSyncButtonUI();
        if (!opts.silent) {
          console.error('ExamCloudSync Error:', err);
        }
        return { status: currentStatus, error: lastErrorMessage };
      });
  }

  function askForCode() {
    currentStatus = 'code_needed';
    lastErrorMessage = isSpanish()
      ? 'Este correo ya tiene un código. Escríbelo tal como aparece en tu otro dispositivo.'
      : 'This email already has a code. Enter it exactly as shown on your other device.';
    updateSyncButtonUI();
    return { status: 'code_needed', error: lastErrorMessage };
  }

  /* ---------- 9. Auto-Sync Reactivo ---------- */
  function scheduleDebouncedSync(delayMs) {
    if (syncDebounceTimer) clearTimeout(syncDebounceTimer);
    syncDebounceTimer = setTimeout(function () {
      if (isConfigured()) {
        syncNow({ silent: true }).catch(function (e) {
          console.warn('ExamCloudSync auto-sync error:', e);
        });
      }
    }, delayMs || 1200);
  }

  // Sincronizar automáticamente cuando el usuario regresa a la pestaña (cambio de dispositivo o pantalla)
  window.addEventListener('focus', function () {
    if (isConfigured()) {
      var last = getLastSync();
      var diffMs = last ? (Date.now() - new Date(last).getTime()) : Infinity;
      if (diffMs > 15000) { // No saturar si enfocó hace menos de 15 segundos
        syncNow({ silent: true });
      }
    }
  });

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && isConfigured()) {
      var last = getLastSync();
      var diffMs = last ? (Date.now() - new Date(last).getTime()) : Infinity;
      if (diffMs > 15000) {
        syncNow({ silent: true });
      }
    }
  });

  /* ---------- 10. Botón en Cabecera e Indicadores Visuales ---------- */
  function ensureHeaderButton() {
    var btn = document.getElementById('cloud-sync-btn');
    if (btn) {
      if (!btn.__examCloudBound) {
        btn.__examCloudBound = true;
        btn.addEventListener('click', function (e) {
          e.preventDefault();
          openModal();
        });
      }
      updateSyncButtonUI();
      return btn;
    }

    var topActions = document.querySelector('.top-actions');
    var topHeader = document.querySelector('header.top');
    var container = topActions || topHeader;
    if (!container) return null;

    var es = !!(window.ExamI18n && window.ExamI18n.getLang && window.ExamI18n.getLang() === 'es');

    btn = document.createElement('button');
    btn.id = 'cloud-sync-btn';
    btn.className = 'sync-pill';
    btn.type = 'button';
    btn.setAttribute('aria-label', es ? 'Sincronizar progreso en la nube' : 'Sync progress to cloud');
    btn.title = es ? 'Sincronizar progreso en la nube (Supabase)' : 'Sync progress to cloud (Supabase)';
    btn.innerHTML = '☁️ <span id="cloud-sync-label">' + (es ? 'Nube' : 'Sync') + '</span>';

    var themeToggle = document.getElementById('theme-toggle');
    if (themeToggle && themeToggle.parentNode === container) {
      container.insertBefore(btn, themeToggle);
    } else {
      container.appendChild(btn);
    }

    btn.__examCloudBound = true;
    btn.addEventListener('click', function (e) {
      e.preventDefault();
      openModal();
    });

    updateSyncButtonUI();
    return btn;
  }

  function updateSyncButtonUI() {
    var btn = document.getElementById('cloud-sync-btn');
    if (!btn) return;

    var label = document.getElementById('cloud-sync-label');
    var email = getEmail();
    var configured = isConfigured();
    var es = !!(window.ExamI18n && window.ExamI18n.getLang && window.ExamI18n.getLang() === 'es');

    btn.classList.remove('sync-ok', 'sync-busy', 'sync-err', 'synced', 'syncing', 'error', 'table_missing', 'unconfigured', 'code_needed');
    btn.setAttribute('aria-label', es ? 'Sincronizar progreso en la nube' : 'Sync progress to cloud');

    if (!configured) {
      btn.classList.add('unconfigured');
      if (label) label.textContent = es ? 'Nube' : 'Sync';
      btn.title = es
        ? '☁️ Nube: Sin configurar (haz clic para conectar tu correo)'
        : '☁️ Cloud: Not configured (click to connect your email)';
      return;
    }

    if (currentStatus === 'code_needed' || getCodeState() === 'needed') {
      btn.classList.add('sync-err', 'code_needed');
      if (label) label.textContent = es ? 'Falta código' : 'Enter code';
      btn.title = es
        ? '🔑 Escribe tu código de sincronización para este correo (' + email + ')'
        : '🔑 Enter your sync code for this email (' + email + ')';
    } else if (currentStatus === 'synced' && getCodeState() === 'unseen') {
      btn.classList.add('sync-ok', 'synced');
      if (label) label.textContent = es ? 'Guarda tu código' : 'Save your code';
      btn.title = es
        ? '🔑 Tu progreso ahora está protegido con un código. Haz clic para verlo y guardarlo.'
        : '🔑 Your progress is now protected by a code. Click to view and save it.';
    } else if (currentStatus === 'syncing') {
      btn.classList.add('sync-busy', 'syncing');
      if (label) label.textContent = es ? 'Nube…' : 'Sync…';
      btn.title = es
        ? '🔄 Sincronizando progreso con Supabase (' + email + ')...'
        : '🔄 Syncing progress with Supabase (' + email + ')...';
    } else if (currentStatus === 'synced') {
      btn.classList.add('sync-ok', 'synced');
      var last = getLastSync();
      var dateStr = '';
      if (last) {
        try {
          dateStr = new Date(last).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        } catch (e) {}
      }
      if (label) label.textContent = es ? 'Nube ✓' : 'Sync ✓';
      btn.title = es
        ? '☁️✓ Sincronizado (' + email + (dateStr ? ' · ' + dateStr : '') + ')'
        : '☁️✓ Synced (' + email + (dateStr ? ' · ' + dateStr : '') + ')';
    } else if (currentStatus === 'table_missing') {
      btn.classList.add('sync-err', 'table_missing');
      if (label) label.textContent = es ? 'Falta SQL' : 'Missing SQL';
      btn.title = es
        ? '⚠️ Supabase: Falta crear la tabla exam_arena_progress (clic para copiar SQL)'
        : '⚠️ Supabase: exam_arena_progress table missing (click to copy SQL)';
    } else if (currentStatus === 'error') {
      btn.classList.add('sync-err', 'error');
      if (label) label.textContent = 'Error';
      btn.title = es
        ? '⚠️ Error de sincronización (' + (lastErrorMessage || 'Verifica la conexión') + ')'
        : '⚠️ Sync error (' + (lastErrorMessage || 'Check connection') + ')';
    } else {
      if (label) label.textContent = es ? 'Nube' : 'Sync';
      btn.title = es
        ? '☁️ Sincronización en la nube lista (' + email + ')'
        : '☁️ Cloud sync ready (' + email + ')';
    }
  }

  /* ---------- 11. Modal de Configuración y Estado ---------- */
  function copyText(text, btnEl, doneLabel) {
    function showFeedback() {
      if (btnEl) {
        var orig = btnEl.innerHTML;
        btnEl.innerHTML = doneLabel;
        setTimeout(function () { btnEl.innerHTML = orig; }, 2500);
      }
    }

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(showFeedback).catch(fallbackCopy);
    } else {
      fallbackCopy();
    }

    function fallbackCopy() {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
        showFeedback();
      } catch (e) {}
      document.body.removeChild(ta);
    }
  }

  function copySqlToClipboard(btnEl) {
    copyText(SUPABASE_SCHEMA_SQL, btnEl, isSpanish() ? '✓ ¡SQL Copiado!' : '✓ SQL Copied!');
  }

  function openModal() {
    closeModal(); // Evitar modales duplicados

    var backdrop = document.createElement('div');
    backdrop.className = 'sync-modal-backdrop';
    backdrop.id = 'cloud-sync-modal-backdrop';

    var stats = getSyncStats();
    var email = getEmail();
    var url = getUrl();
    var key = getKey();
    var code = formatCode(getCode());
    var codeState = getCodeState();
    var codeNeeded = codeState === 'needed';
    var lastSync = getLastSync();
    var isExpanded = !url || !key; // Si faltan credenciales, mostrar desplegado por defecto
    var es = !!(window.ExamI18n && window.ExamI18n.getLang && window.ExamI18n.getLang() === 'es');

    var statusLabel = es ? 'Sin configurar' : 'Not configured';
    var statusClass = '';
    if (isConfigured()) {
      if (currentStatus === 'synced') { statusLabel = es ? 'Sincronizado' : 'Synced'; statusClass = 'ok'; }
      else if (currentStatus === 'syncing') { statusLabel = es ? 'Sincronizando...' : 'Syncing...'; statusClass = ''; }
      else if (currentStatus === 'table_missing') { statusLabel = es ? 'Falta tabla SQL en Supabase' : 'Missing SQL table in Supabase'; statusClass = 'err'; }
      else if (currentStatus === 'code_needed') { statusLabel = es ? 'Falta tu código' : 'Code needed'; statusClass = 'err'; }
      else if (currentStatus === 'error') { statusLabel = es ? 'Error de conexión' : 'Connection error'; statusClass = 'err'; }
    }

    var lastSyncText = es ? 'Nunca' : 'Never';
    if (lastSync) {
      try {
        lastSyncText = new Date(lastSync).toLocaleString();
      } catch (e) {
        lastSyncText = lastSync;
      }
    }

    var toggleHideText = es ? '▼ Ocultar credenciales de Supabase' : '▼ Hide Supabase credentials';
    var toggleShowText = es ? '▶ Configurar URL y Clave de Supabase' : '▶ Configure Supabase URL & Anon Key';
    var codeHelp;
    if (code) {
      codeHelp = es
        ? '<b>Guárdalo.</b> Lo necesitas para entrar desde otro dispositivo o si este navegador borra sus datos.'
        : '<b>Save it.</b> You need it to connect another device, or if this browser clears its data.';
    } else if (codeNeeded) {
      codeHelp = es
        ? 'Está en Exam Arena, en el dispositivo donde ya sincronizas: toca el botón de la nube.'
        : 'Find it in Exam Arena on the device you already sync from: tap the cloud button.';
    } else {
      codeHelp = es
        ? '¿Primera vez? Déjalo vacío y se crea uno. Si ya tienes un código, escríbelo aquí.'
        : 'First time? Leave it empty and one is created. If you already have a code, enter it here.';
    }
    var btnSaveDefaultText = es ? 'Guardar y Sincronizar' : 'Save & Sync';

    backdrop.innerHTML = [
      '<div class="sync-modal" role="dialog" aria-modal="true" aria-labelledby="cloud-sync-title">',
      '  <h2 id="cloud-sync-title">' + (es ? '☁️ Sincronización en la Nube' : '☁️ Cloud Sync') + '</h2>',
      '  <p class="sync-desc">' + (es ? 'Unifica y conserva tu progreso en tiempo real entre tu celular, computadora y cualquier navegador mediante Supabase.' : 'Unify and preserve your progress in real time across mobile, desktop, and any browser via Supabase.') + '</p>',
      '',
      '  <div class="sync-status-box ' + statusClass + '">',
      '    <div><b>' + (es ? 'Estado:' : 'Status:') + '</b> ' + statusLabel + '</div>',
      '    <div><b>' + (es ? 'Última sincronización:' : 'Last synced:') + '</b> ' + lastSyncText + '</div>',
      '    <div><b>' + (es ? 'Respuestas totales:' : 'Total answers:') + '</b> ' + (es ? (stats.totalAnswers + ' respuestas (' + stats.totalSessions + ' sesiones completadas)') : (stats.totalAnswers + ' answers (' + stats.totalSessions + ' completed sessions)')) + '</div>',
      lastErrorMessage ? '    <div style="margin-top:0.35rem;color:var(--bad)">⚠️ ' + escapeHtml(lastErrorMessage) + '</div>' : '',
      '  </div>',
      '',
      '  <div class="sync-field">',
      '    <label for="cloud-input-email">' + (es ? 'Correo Electrónico' : 'Email Address') + '</label>',
      '    <input type="email" id="cloud-input-email" placeholder="user@example.com" value="' + escapeHtml(email) + '" autocomplete="email" spellcheck="false">',
      '    <small style="color:var(--muted);font-size:0.78rem;display:block;margin-top:0.35rem">' + (es ? 'Usa el mismo correo y el mismo código en todos tus dispositivos.' : 'Use the same email and the same code on all your devices.') + '</small>',
      '  </div>',
      '',
      '  <div class="sync-field">',
      '    <label for="cloud-input-code">' + (es ? 'Código de sincronización' : 'Sync code') + '</label>',
      '    <div style="display:flex;gap:0.5rem;align-items:center">',
      '      <input type="text" id="cloud-input-code" placeholder="XXXXX-XXXXX-XXXXX-XXXXX" value="' + escapeHtml(code) + '" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false" style="font-family:monospace;flex:1;min-width:0">',
      code ? '      <button type="button" id="cloud-btn-copy-code" style="padding:0.5rem 0.8rem;font-size:0.8rem;cursor:pointer;border-radius:var(--radius-pill);border:1px solid var(--line);background:var(--card);color:var(--txt)">' + (es ? 'Copiar' : 'Copy') + '</button>' : '',
      '    </div>',
      '    <small id="cloud-code-help" style="color:var(--muted);font-size:0.78rem;display:block;margin-top:0.35rem">' + codeHelp + '</small>',
      '  </div>',
      '',
      '  <div style="margin-bottom:0.75rem">',
      '    <button type="button" id="cloud-advanced-toggle" style="background:none;border:none;color:var(--blue);cursor:pointer;font-weight:600;font-size:0.84rem;padding:0;text-align:left;display:inline-flex;align-items:center;gap:0.35rem">',
      '      ' + (isExpanded ? toggleHideText : toggleShowText) + '',
      '    </button>',
      '  </div>',
      '',
      '  <div id="cloud-advanced-panel" style="display:' + (isExpanded ? 'block' : 'none') + ';margin-bottom:1rem;padding:1rem;border-radius:var(--radius-md);background:var(--surface-2);border:1px dashed var(--line)">',
      '    <div class="sync-field">',
      '      <label for="cloud-input-url">Supabase Project URL</label>',
      '      <input type="text" id="cloud-input-url" placeholder="https://xyzcompany.supabase.co" value="' + url + '" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false">',
      '    </div>',
      '    <div class="sync-field">',
      '      <label for="cloud-input-key">Supabase Anon Public Key</label>',
      '      <input type="text" id="cloud-input-key" placeholder="eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..." value="' + key + '" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" data-1p-ignore="true" data-lpignore="true" style="font-family:monospace;font-size:0.78rem">',
      '      <small style="color:var(--muted);font-size:0.76rem;display:block;margin-top:0.25rem">' + (es ? 'Clave pública anónima (anon key). Es pública por diseño: la tabla está cerrada y solo se entra con correo y código.' : 'Anonymous public key (anon key). Public by design: the table is closed and only email plus code gets in.') + '</small>',
      '    </div>',
      '    <div class="sql-copy-box" style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;flex-wrap:wrap">',
      '      <span>' + (es ? '¿Nuevo proyecto Supabase? Copia el script SQL:' : 'New Supabase project? Copy the setup SQL script:') + '</span>',
      '      <button type="button" id="cloud-btn-copy-sql" style="padding:0.4rem 0.8rem;font-size:0.8rem;cursor:pointer;border-radius:var(--radius-pill);border:1px solid var(--line);background:var(--card);color:var(--txt)">',
      '        ' + (es ? '📋 Copiar SQL de tabla/RPC' : '📋 Copy table/RPC SQL') + '',
      '      </button>',
      '    </div>',
      '  </div>',
      '',
      '  <div class="sync-actions">',
      email ? '    <button type="button" id="cloud-btn-disconnect" style="background:transparent;color:var(--bad);border:1px solid rgba(220,38,38,0.3);border-radius:var(--radius-pill);cursor:pointer;padding:0.55rem 1rem">' + (es ? 'Desconectar cuenta' : 'Disconnect account') + '</button>' : '',
      '    <div style="flex:1"></div>',
      '    <button type="button" id="cloud-btn-cancel" style="background:var(--surface-2);color:var(--txt);border:1px solid var(--line);border-radius:var(--radius-pill);cursor:pointer;padding:0.55rem 1.1rem">' + (es ? 'Cerrar' : 'Close') + '</button>',
      '    <button type="button" id="cloud-btn-save" class="primary" style="background:linear-gradient(135deg,var(--blue,#2563eb),#1d4ed8);color:#ffffff;border:none;border-radius:var(--radius-pill);cursor:pointer;padding:0.55rem 1.25rem;font-weight:600">' + btnSaveDefaultText + '</button>',
      '  </div>',
      '</div>'
    ].join('\n');

    document.body.appendChild(backdrop);
    if (code && codeState === 'unseen') {
      storeCode(code, 'ok');
      updateSyncButtonUI();
    }

    // Eventos del modal
    var btnCancel = backdrop.querySelector('#cloud-btn-cancel');
    var btnSave = backdrop.querySelector('#cloud-btn-save');
    var btnDisconnect = backdrop.querySelector('#cloud-btn-disconnect');
    var btnCopySql = backdrop.querySelector('#cloud-btn-copy-sql');
    var toggleAdv = backdrop.querySelector('#cloud-advanced-toggle');
    var advPanel = backdrop.querySelector('#cloud-advanced-panel');

    var btnCopyCode = backdrop.querySelector('#cloud-btn-copy-code');

    if (btnCopyCode) {
      btnCopyCode.onclick = function () {
        copyText(code, btnCopyCode, es ? '✓ Copiado' : '✓ Copied');
      };
    }

    function close() {
      if (backdrop && backdrop.parentNode) {
        backdrop.parentNode.removeChild(backdrop);
      }
    }

    if (btnCancel) btnCancel.onclick = close;

    backdrop.onclick = function (e) {
      if (e.target === backdrop) close();
    };

    document.addEventListener('keydown', function onEsc(e) {
      if (e.key === 'Escape') {
        close();
        document.removeEventListener('keydown', onEsc);
      }
    });

    if (toggleAdv && advPanel) {
      toggleAdv.onclick = function () {
        var isHidden = advPanel.style.display === 'none';
        advPanel.style.display = isHidden ? 'block' : 'none';
        toggleAdv.innerHTML = isHidden ? toggleHideText : toggleShowText;
      };
    }

    if (btnCopySql) {
      btnCopySql.onclick = function () {
        copySqlToClipboard(btnCopySql);
      };
    }

    if (btnDisconnect) {
      btnDisconnect.onclick = function () {
        var confirmMsg = es
          ? '¿Desconectar la cuenta en la nube? Tu progreso local en este navegador no se borrará. Para volver a conectarte vas a necesitar tu código: ' + (code || '-')
          : 'Disconnect cloud account? Your local progress in this browser will not be deleted. You will need your code to reconnect: ' + (code || '-');
        if (confirm(confirmMsg)) {
          disconnect();
          close();
        }
      };
    }

    if (btnSave) {
      btnSave.onclick = function () {
        var inEmail = backdrop.querySelector('#cloud-input-email');
        var inUrl = backdrop.querySelector('#cloud-input-url');
        var inKey = backdrop.querySelector('#cloud-input-key');
        var inCode = backdrop.querySelector('#cloud-input-code');
        var typedCode = normalizeCode(inCode ? inCode.value : '');
        var emailChanged = normalizeEmail(inEmail ? inEmail.value : '') !== email;

        if (typedCode && typedCode.length < CODE_LENGTH) {
          alert(es ? 'El código está incompleto: son ' + CODE_LENGTH + ' letras y números.' : 'The code is incomplete: it has ' + CODE_LENGTH + ' letters and numbers.');
          inCode.focus();
          return;
        }
        if (codeNeeded && !typedCode && !emailChanged) {
          alert(es ? 'Escribe el código de sincronización de este correo.' : 'Enter the sync code for this email.');
          inCode.focus();
          return;
        }

        var newEmail = setEmail(inEmail ? inEmail.value : '');
        var rawUrl = inUrl ? String(inUrl.value || '').trim().replace(/\/+$/, '') : '';
        var rawKey = inKey ? String(inKey.value || '').trim() : '';
        var newUrl = setUrl(rawUrl === DEFAULT_SUPABASE_URL ? '' : rawUrl) || DEFAULT_SUPABASE_URL;
        var newKey = setKey(rawKey === DEFAULT_SUPABASE_ANON_KEY ? '' : rawKey) || DEFAULT_SUPABASE_ANON_KEY;

        if (!newEmail) {
          alert(es ? 'Por favor ingresa un correo electrónico válido.' : 'Please enter a valid email address.');
          if (inEmail) inEmail.focus();
          return;
        }

        if (!newUrl || !newKey) {
          alert(es ? 'Por favor completa la URL y Anon Key del proyecto Supabase.' : 'Please enter the Supabase project URL and Anon Key.');
          if (advPanel) advPanel.style.display = 'block';
          if (inUrl && !newUrl) inUrl.focus();
          else if (inKey) inKey.focus();
          return;
        }

        // Un código distinto al que estaba guardado lo escribió la persona. Al
        // cambiar de correo, el código anterior no sirve y setEmail ya lo borró.
        if (typedCode && typedCode !== normalizeCode(code)) storeCode(typedCode, 'ok');

        btnSave.disabled = true;
        btnSave.innerHTML = es ? '🔄 Sincronizando...' : '🔄 Syncing...';

        syncNow({ silent: false })
          .then(function (res) {
            btnSave.disabled = false;
            btnSave.innerHTML = btnSaveDefaultText;
            if (res && res.status === 'synced' && getCodeState() !== 'unseen') {
              close();
            } else {
              openModal();
            }
          })
          .catch(function () {
            btnSave.disabled = false;
            btnSave.innerHTML = btnSaveDefaultText;
            openModal();
          });
      };
    }
  }

  function closeModal() {
    var existing = document.getElementById('cloud-sync-modal-backdrop');
    if (existing && existing.parentNode) {
      existing.parentNode.removeChild(existing);
    }
  }

  /* ---------- 12. Inicialización Automática ---------- */
  function init() {
    ensureHeaderButton();

    if (window && window.addEventListener) {
      window.addEventListener('exam-arena-lang-change', function () {
        updateSyncButtonUI();
      });
    }

    // Precargar trackers de los 4 exámenes
    EXAM_IDS.forEach(function (appId) {
      getTracker(appId);
    });

    // Si ya está configurado, realizar pull inicial en segundo plano tras 1 segundo
    if (isConfigured()) {
      setTimeout(function () {
        syncNow({ silent: true }).catch(function () {});
      }, 1000);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  /* ---------- 13. Exposición Global ---------- */
  window.ExamCloudSync = {
    DEFAULT_SUPABASE_URL: DEFAULT_SUPABASE_URL,
    DEFAULT_SUPABASE_ANON_KEY: DEFAULT_SUPABASE_ANON_KEY,
    EXAM_IDS: EXAM_IDS,
    getEmail: getEmail,
    setEmail: setEmail,
    getUrl: getUrl,
    setUrl: setUrl,
    getKey: getKey,
    setKey: setKey,
    getCode: function () { return formatCode(getCode()); },
    getLastSync: getLastSync,
    isConfigured: isConfigured,
    getStatus: function () { return currentStatus; },
    getSyncStats: getSyncStats,
    mergeAppData: mergeAppData,
    syncNow: syncNow,
    registerTrackers: registerTrackers,
    openModal: openModal,
    closeModal: closeModal,
    copySqlToClipboard: function () { copySqlToClipboard(null); },
    getSchemaSql: function () { return SUPABASE_SCHEMA_SQL; },
    init: init
  };

})(window, document);
