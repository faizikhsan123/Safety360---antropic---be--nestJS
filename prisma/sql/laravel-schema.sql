-- Schema-only pg_dump of the Laravel TEST database (safety360_test) at the time of M0. No data.
-- Laravel owns the schema until cut-over; regenerate this file from Laravel migrations when they change.
-- Create the Nest DB with:  psql -d safety360_nest -f prisma/sql/laravel-schema.sql  then the files in prisma/sql/nest-owned/
--
-- PostgreSQL database dump
--

\restrict kwlfncmsyyBtNcOnjbNbK0B5L8B0BNa57eX3hE8bgQN6iX54SJM1vRPVnM8DqoK

-- Dumped from database version 18.6
-- Dumped by pg_dump version 18.6

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: activity_categories; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.activity_categories (
    id bigint NOT NULL,
    name character varying(255) NOT NULL,
    created_by bigint,
    updated_by bigint,
    deletion_reason text,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    deleted_at timestamp(0) without time zone
);


--
-- Name: activity_categories_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.activity_categories_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: activity_categories_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.activity_categories_id_seq OWNED BY public.activity_categories.id;


--
-- Name: activity_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.activity_log (
    id bigint NOT NULL,
    log_name character varying(255),
    description text NOT NULL,
    subject_type character varying(255),
    subject_id bigint,
    event character varying(255),
    causer_type character varying(255),
    causer_id bigint,
    attribute_changes json,
    properties json,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: activity_log_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.activity_log_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: activity_log_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.activity_log_id_seq OWNED BY public.activity_log.id;


--
-- Name: app_settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.app_settings (
    id bigint NOT NULL,
    key character varying(100) NOT NULL,
    value jsonb,
    created_by bigint,
    updated_by bigint,
    deletion_reason text,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    deleted_at timestamp(0) without time zone
);


--
-- Name: app_settings_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.app_settings_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: app_settings_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.app_settings_id_seq OWNED BY public.app_settings.id;


--
-- Name: areas; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.areas (
    id bigint NOT NULL,
    code character varying(30) NOT NULL,
    name character varying(255) NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_by bigint,
    updated_by bigint,
    deletion_reason text,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    deleted_at timestamp(0) without time zone
);


--
-- Name: areas_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.areas_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: areas_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.areas_id_seq OWNED BY public.areas.id;


--
-- Name: attachments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.attachments (
    id bigint NOT NULL,
    attachable_type character varying(255) NOT NULL,
    attachable_id bigint NOT NULL,
    disk character varying(30) DEFAULT 'local'::character varying NOT NULL,
    path character varying(500) NOT NULL,
    file_name character varying(255) NOT NULL,
    mime character varying(100) NOT NULL,
    size bigint NOT NULL,
    caption character varying(255),
    include_in_report boolean DEFAULT true NOT NULL,
    kind character varying(255) NOT NULL,
    created_by bigint,
    updated_by bigint,
    deletion_reason text,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    deleted_at timestamp(0) without time zone,
    CONSTRAINT attachments_kind_check CHECK (((kind)::text = ANY ((ARRAY['photo'::character varying, 'document'::character varying])::text[]))),
    CONSTRAINT attachments_size_check CHECK ((size >= 0))
);


--
-- Name: attachments_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.attachments_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: attachments_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.attachments_id_seq OWNED BY public.attachments.id;


--
-- Name: cache; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cache (
    key character varying(255) NOT NULL,
    value text NOT NULL,
    expiration integer NOT NULL
);


--
-- Name: cache_locks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cache_locks (
    key character varying(255) NOT NULL,
    owner character varying(255) NOT NULL,
    expiration integer NOT NULL
);


--
-- Name: checklist_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.checklist_items (
    id bigint NOT NULL,
    checklist_template_id bigint NOT NULL,
    group_name character varying(100) NOT NULL,
    text character varying(500) NOT NULL,
    sort_order smallint NOT NULL,
    note_required_on_no boolean DEFAULT true NOT NULL,
    created_by bigint,
    updated_by bigint,
    deletion_reason text,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    deleted_at timestamp(0) without time zone
);


--
-- Name: checklist_items_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.checklist_items_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: checklist_items_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.checklist_items_id_seq OWNED BY public.checklist_items.id;


--
-- Name: checklist_templates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.checklist_templates (
    id bigint NOT NULL,
    name character varying(255) NOT NULL,
    version integer NOT NULL,
    status character varying(255) DEFAULT 'Draft'::character varying NOT NULL,
    published_at timestamp(0) without time zone,
    area_id bigint NOT NULL,
    created_by bigint,
    updated_by bigint,
    deletion_reason text,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    deleted_at timestamp(0) without time zone,
    CONSTRAINT checklist_templates_status_check CHECK (((status)::text = ANY ((ARRAY['Draft'::character varying, 'Published'::character varying, 'Archived'::character varying])::text[])))
);


--
-- Name: checklist_templates_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.checklist_templates_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: checklist_templates_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.checklist_templates_id_seq OWNED BY public.checklist_templates.id;


--
-- Name: contracts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.contracts (
    id bigint NOT NULL,
    number character varying(255) NOT NULL,
    description character varying(255) NOT NULL,
    client character varying(255) NOT NULL,
    owner_department character varying(255) NOT NULL,
    crp character varying(255),
    pjo_name character varying(255),
    contractor_number character varying(255),
    iujp_number character varying(255),
    work_section character varying(255),
    sap_department character varying(255),
    is_iujp_holder boolean DEFAULT false NOT NULL,
    start_date date NOT NULL,
    end_date date NOT NULL,
    manpower_plan integer DEFAULT 0 NOT NULL,
    scope_of_work text,
    area_id bigint NOT NULL,
    created_by bigint,
    updated_by bigint,
    deletion_reason text,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    deleted_at timestamp(0) without time zone,
    CONSTRAINT contracts_dates_check CHECK ((end_date >= start_date)),
    CONSTRAINT contracts_manpower_check CHECK ((manpower_plan >= 0))
);


--
-- Name: contracts_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.contracts_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: contracts_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.contracts_id_seq OWNED BY public.contracts.id;


--
-- Name: document_counters; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.document_counters (
    id bigint NOT NULL,
    prefix character varying(10) NOT NULL,
    year smallint NOT NULL,
    last_number integer DEFAULT 0 NOT NULL,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: document_counters_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.document_counters_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: document_counters_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.document_counters_id_seq OWNED BY public.document_counters.id;


--
-- Name: equipment; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.equipment (
    id bigint NOT NULL,
    tag character varying(50) NOT NULL,
    component_name character varying(255) NOT NULL,
    service_description character varying(255),
    location character varying(255) NOT NULL,
    status character varying(255) DEFAULT 'Active'::character varying NOT NULL,
    area_id bigint NOT NULL,
    instrument_type_id bigint NOT NULL,
    plant_area_id bigint NOT NULL,
    created_by bigint,
    updated_by bigint,
    deletion_reason text,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    deleted_at timestamp(0) without time zone,
    CONSTRAINT equipment_status_check CHECK (((status)::text = ANY ((ARRAY['Active'::character varying, 'Standby'::character varying, 'Dismantled'::character varying])::text[])))
);


--
-- Name: equipment_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.equipment_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: equipment_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.equipment_id_seq OWNED BY public.equipment.id;


--
-- Name: failed_jobs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.failed_jobs (
    id bigint NOT NULL,
    uuid character varying(255) NOT NULL,
    connection text NOT NULL,
    queue text NOT NULL,
    payload text NOT NULL,
    exception text NOT NULL,
    failed_at timestamp(0) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);


--
-- Name: failed_jobs_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.failed_jobs_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: failed_jobs_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.failed_jobs_id_seq OWNED BY public.failed_jobs.id;


--
-- Name: incident_types; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.incident_types (
    id bigint NOT NULL,
    name character varying(255) NOT NULL,
    counts_as_accident boolean DEFAULT false NOT NULL,
    requires_description boolean DEFAULT false NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    created_by bigint,
    updated_by bigint,
    deletion_reason text,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    deleted_at timestamp(0) without time zone
);


--
-- Name: incident_types_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.incident_types_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: incident_types_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.incident_types_id_seq OWNED BY public.incident_types.id;


--
-- Name: incident_workers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.incident_workers (
    incident_id bigint NOT NULL,
    worker_id bigint NOT NULL
);


--
-- Name: incidents; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.incidents (
    id bigint NOT NULL,
    number character varying(24) NOT NULL,
    date date NOT NULL,
    "time" time(0) without time zone NOT NULL,
    area_id bigint NOT NULL,
    incident_type_id bigint NOT NULL,
    type_other character varying(255),
    severity character varying(255) NOT NULL,
    location character varying(255) NOT NULL,
    description text NOT NULL,
    immediate_action text NOT NULL,
    lost_workdays integer DEFAULT 0 NOT NULL,
    status character varying(255) DEFAULT 'Reported'::character varying NOT NULL,
    root_cause text,
    corrective_action text,
    deletion_reason text,
    created_by bigint,
    updated_by bigint,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    deleted_at timestamp(0) without time zone,
    plant_area_id bigint,
    CONSTRAINT incidents_severity_check CHECK (((severity)::text = ANY ((ARRAY['Minor'::character varying, 'Moderate'::character varying, 'Major'::character varying, 'Fatal'::character varying])::text[]))),
    CONSTRAINT incidents_status_check CHECK (((status)::text = ANY ((ARRAY['Reported'::character varying, 'Investigating'::character varying, 'Closed'::character varying])::text[])))
);


--
-- Name: incidents_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.incidents_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: incidents_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.incidents_id_seq OWNED BY public.incidents.id;


--
-- Name: inspection_answers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.inspection_answers (
    id bigint NOT NULL,
    inspection_id bigint NOT NULL,
    checklist_item_id bigint NOT NULL,
    answer character varying(255),
    note text,
    version integer DEFAULT 0 NOT NULL,
    created_by bigint,
    updated_by bigint,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    deleted_at timestamp(0) without time zone,
    CONSTRAINT inspection_answers_answer_check CHECK (((answer)::text = ANY ((ARRAY['YES'::character varying, 'NO'::character varying, 'NA'::character varying])::text[])))
);


--
-- Name: inspection_answers_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.inspection_answers_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: inspection_answers_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.inspection_answers_id_seq OWNED BY public.inspection_answers.id;


--
-- Name: inspection_equipment; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.inspection_equipment (
    inspection_id bigint NOT NULL,
    equipment_id bigint NOT NULL,
    tag character varying(255) NOT NULL
);


--
-- Name: inspections; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.inspections (
    id bigint NOT NULL,
    number character varying(255),
    date date NOT NULL,
    area_id bigint NOT NULL,
    location character varying(255),
    job_description text,
    worker_count integer,
    inspector_id bigint,
    inspector_name character varying(255),
    checklist_template_id bigint NOT NULL,
    template_version integer NOT NULL,
    status character varying(255) DEFAULT 'Draft'::character varying NOT NULL,
    acknowledged_by bigint,
    acknowledger_name character varying(255),
    acknowledged_at timestamp(0) with time zone,
    wizard_step smallint DEFAULT '1'::smallint NOT NULL,
    version integer DEFAULT 0 NOT NULL,
    deletion_reason text,
    created_by bigint,
    updated_by bigint,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    deleted_at timestamp(0) without time zone,
    plant_area_id bigint,
    CONSTRAINT inspections_status_check CHECK (((status)::text = ANY ((ARRAY['Draft'::character varying, 'Submitted'::character varying, 'Acknowledged'::character varying])::text[])))
);


--
-- Name: inspections_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.inspections_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: inspections_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.inspections_id_seq OWNED BY public.inspections.id;


--
-- Name: instrument_types; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.instrument_types (
    id bigint NOT NULL,
    name character varying(255) NOT NULL,
    created_by bigint,
    updated_by bigint,
    deletion_reason text,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    deleted_at timestamp(0) without time zone
);


--
-- Name: instrument_types_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.instrument_types_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: instrument_types_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.instrument_types_id_seq OWNED BY public.instrument_types.id;


--
-- Name: job_batches; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.job_batches (
    id character varying(255) NOT NULL,
    name character varying(255) NOT NULL,
    total_jobs integer NOT NULL,
    pending_jobs integer NOT NULL,
    failed_jobs integer NOT NULL,
    failed_job_ids text NOT NULL,
    options text,
    cancelled_at integer,
    created_at integer NOT NULL,
    finished_at integer
);


--
-- Name: jobs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.jobs (
    id bigint NOT NULL,
    queue character varying(255) NOT NULL,
    payload text NOT NULL,
    attempts smallint NOT NULL,
    reserved_at integer,
    available_at integer NOT NULL,
    created_at integer NOT NULL
);


--
-- Name: jobs_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.jobs_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: jobs_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.jobs_id_seq OWNED BY public.jobs.id;


--
-- Name: manpower_plans; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.manpower_plans (
    id bigint NOT NULL,
    contract_id bigint NOT NULL,
    area_id bigint NOT NULL,
    period character varying(7) NOT NULL,
    management_level integer DEFAULT 0 NOT NULL,
    skilled_labor integer DEFAULT 0 NOT NULL,
    helper integer DEFAULT 0 NOT NULL,
    created_by bigint,
    updated_by bigint,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    deleted_at timestamp(0) without time zone
);


--
-- Name: manpower_plans_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.manpower_plans_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: manpower_plans_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.manpower_plans_id_seq OWNED BY public.manpower_plans.id;


--
-- Name: migrations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.migrations (
    id integer NOT NULL,
    migration character varying(255) NOT NULL,
    batch integer NOT NULL
);


--
-- Name: migrations_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.migrations_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: migrations_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.migrations_id_seq OWNED BY public.migrations.id;


--
-- Name: mo_ptw; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mo_ptw (
    id bigint NOT NULL,
    area_id bigint NOT NULL,
    equipment_id bigint NOT NULL,
    tech_activity_id bigint,
    mo_type character varying(255) NOT NULL,
    mo_number character varying(12),
    ptw_number character varying(100),
    description text NOT NULL,
    mo_date date NOT NULL,
    valid_from date NOT NULL,
    valid_to date NOT NULL,
    status character varying(255) DEFAULT 'Open'::character varying NOT NULL,
    ptw_closed boolean DEFAULT false NOT NULL,
    ptw_closed_date date,
    note text,
    created_by bigint,
    updated_by bigint,
    deletion_reason text,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    deleted_at timestamp(0) without time zone,
    CONSTRAINT mo_ptw_mo_type_check CHECK (((mo_type)::text = ANY ((ARRAY['number'::character varying, 'commissioning'::character varying, 'none'::character varying])::text[]))),
    CONSTRAINT mo_ptw_status_check CHECK (((status)::text = ANY ((ARRAY['Open'::character varying, 'Done'::character varying])::text[])))
);


--
-- Name: mo_ptw_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.mo_ptw_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: mo_ptw_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.mo_ptw_id_seq OWNED BY public.mo_ptw.id;


--
-- Name: model_has_permissions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.model_has_permissions (
    permission_id bigint NOT NULL,
    model_type character varying(255) NOT NULL,
    model_id bigint NOT NULL
);


--
-- Name: model_has_roles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.model_has_roles (
    role_id bigint NOT NULL,
    model_type character varying(255) NOT NULL,
    model_id bigint NOT NULL
);


--
-- Name: password_reset_tokens; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.password_reset_tokens (
    email character varying(255) NOT NULL,
    token character varying(255) NOT NULL,
    created_at timestamp(0) without time zone
);


--
-- Name: permissions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.permissions (
    id bigint NOT NULL,
    name character varying(255) NOT NULL,
    guard_name character varying(255) NOT NULL,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: permissions_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.permissions_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: permissions_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.permissions_id_seq OWNED BY public.permissions.id;


--
-- Name: personal_access_tokens; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.personal_access_tokens (
    id bigint NOT NULL,
    tokenable_type character varying(255) NOT NULL,
    tokenable_id bigint NOT NULL,
    name text NOT NULL,
    token character varying(64) NOT NULL,
    abilities text,
    last_used_at timestamp(0) without time zone,
    expires_at timestamp(0) without time zone,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: personal_access_tokens_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.personal_access_tokens_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: personal_access_tokens_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.personal_access_tokens_id_seq OWNED BY public.personal_access_tokens.id;


--
-- Name: plant_areas; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.plant_areas (
    id bigint NOT NULL,
    name character varying(255) NOT NULL,
    description text,
    sort_order integer DEFAULT 0 NOT NULL,
    created_by bigint,
    updated_by bigint,
    deletion_reason text,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    deleted_at timestamp(0) without time zone
);


--
-- Name: plant_areas_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.plant_areas_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: plant_areas_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.plant_areas_id_seq OWNED BY public.plant_areas.id;


--
-- Name: positions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.positions (
    id bigint NOT NULL,
    name character varying(255) NOT NULL,
    stat_group character varying(30) NOT NULL,
    tna_group character varying(30) NOT NULL,
    shr_group character varying(30) NOT NULL,
    created_by bigint,
    updated_by bigint,
    deletion_reason text,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    deleted_at timestamp(0) without time zone
);


--
-- Name: positions_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.positions_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: positions_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.positions_id_seq OWNED BY public.positions.id;


--
-- Name: ppe_categories; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ppe_categories (
    id bigint NOT NULL,
    name character varying(255) NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    created_by bigint,
    updated_by bigint,
    deletion_reason text,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    deleted_at timestamp(0) without time zone
);


--
-- Name: ppe_categories_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.ppe_categories_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ppe_categories_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.ppe_categories_id_seq OWNED BY public.ppe_categories.id;


--
-- Name: ppe_check_types; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ppe_check_types (
    id bigint NOT NULL,
    name character varying(255) NOT NULL,
    created_by bigint,
    updated_by bigint,
    deletion_reason text,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    deleted_at timestamp(0) without time zone
);


--
-- Name: ppe_check_types_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.ppe_check_types_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ppe_check_types_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.ppe_check_types_id_seq OWNED BY public.ppe_check_types.id;


--
-- Name: ppe_criteria; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ppe_criteria (
    id bigint NOT NULL,
    ppe_check_type_id bigint NOT NULL,
    text character varying(500) NOT NULL,
    sort_order smallint DEFAULT '0'::smallint NOT NULL,
    created_by bigint,
    updated_by bigint,
    deletion_reason text,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    deleted_at timestamp(0) without time zone
);


--
-- Name: ppe_criteria_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.ppe_criteria_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ppe_criteria_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.ppe_criteria_id_seq OWNED BY public.ppe_criteria.id;


--
-- Name: ppe_inspection_results; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ppe_inspection_results (
    id bigint NOT NULL,
    ppe_inspection_id bigint NOT NULL,
    ppe_check_type_id bigint NOT NULL,
    ppe_criterion_id bigint NOT NULL,
    worker_id bigint NOT NULL,
    type_name character varying(255) NOT NULL,
    criterion_text character varying(500) NOT NULL,
    sort_order integer NOT NULL,
    result character varying(255),
    version integer DEFAULT 0 NOT NULL,
    note text,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    deleted_at timestamp(0) without time zone,
    created_by bigint,
    updated_by bigint,
    CONSTRAINT ppe_inspection_results_result_check CHECK (((result)::text = ANY ((ARRAY['OK'::character varying, 'TL'::character varying, 'X'::character varying, 'NA'::character varying])::text[])))
);


--
-- Name: ppe_inspection_results_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.ppe_inspection_results_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ppe_inspection_results_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.ppe_inspection_results_id_seq OWNED BY public.ppe_inspection_results.id;


--
-- Name: ppe_inspection_workers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ppe_inspection_workers (
    id bigint NOT NULL,
    ppe_inspection_id bigint NOT NULL,
    worker_id bigint NOT NULL,
    name character varying(255) NOT NULL,
    uid character varying(255) NOT NULL,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: ppe_inspection_workers_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.ppe_inspection_workers_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ppe_inspection_workers_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.ppe_inspection_workers_id_seq OWNED BY public.ppe_inspection_workers.id;


--
-- Name: ppe_inspections; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ppe_inspections (
    id bigint NOT NULL,
    area_id bigint NOT NULL,
    period character varying(7) NOT NULL,
    date date NOT NULL,
    inspector_id bigint,
    status character varying(255) DEFAULT 'Draft'::character varying NOT NULL,
    reopen_reason text,
    completed_at timestamp(0) without time zone,
    deleted_at timestamp(0) without time zone,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    created_by bigint,
    updated_by bigint,
    CONSTRAINT ppe_inspections_status_check CHECK (((status)::text = ANY ((ARRAY['Draft'::character varying, 'Completed'::character varying])::text[])))
);


--
-- Name: ppe_inspections_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.ppe_inspections_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ppe_inspections_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.ppe_inspections_id_seq OWNED BY public.ppe_inspections.id;


--
-- Name: ppe_issues; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ppe_issues (
    id bigint NOT NULL,
    date date NOT NULL,
    area_id bigint NOT NULL,
    ppe_item_id bigint NOT NULL,
    size character varying(30) DEFAULT ''::character varying NOT NULL,
    qty integer NOT NULL,
    worker_id bigint NOT NULL,
    reason character varying(255) NOT NULL,
    note text,
    source_key character varying(255),
    created_by bigint,
    updated_by bigint,
    deletion_reason text,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    deleted_at timestamp(0) without time zone,
    CONSTRAINT ppe_issues_qty_positive CHECK ((qty > 0)),
    CONSTRAINT ppe_issues_reason_check CHECK (((reason)::text = ANY ((ARRAY['New'::character varying, 'Damaged'::character varying, 'Lost'::character varying])::text[])))
);


--
-- Name: ppe_issues_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.ppe_issues_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ppe_issues_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.ppe_issues_id_seq OWNED BY public.ppe_issues.id;


--
-- Name: ppe_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ppe_items (
    id bigint NOT NULL,
    name character varying(255) NOT NULL,
    specification text,
    unit character varying(30) DEFAULT 'pcs'::character varying NOT NULL,
    sizes jsonb DEFAULT '[]'::jsonb NOT NULL,
    min_stock integer,
    is_active boolean DEFAULT true NOT NULL,
    ppe_category_id bigint NOT NULL,
    ppe_check_type_id bigint,
    created_by bigint,
    updated_by bigint,
    deletion_reason text,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    deleted_at timestamp(0) without time zone,
    CONSTRAINT ppe_items_sizes_check CHECK ((jsonb_typeof(sizes) = 'array'::text))
);


--
-- Name: ppe_items_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.ppe_items_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ppe_items_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.ppe_items_id_seq OWNED BY public.ppe_items.id;


--
-- Name: ppe_not_applicable; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ppe_not_applicable (
    id bigint NOT NULL,
    worker_id bigint NOT NULL,
    ppe_item_id bigint NOT NULL,
    reason text NOT NULL,
    created_by bigint,
    updated_by bigint,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    deleted_at timestamp(0) without time zone
);


--
-- Name: ppe_not_applicable_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.ppe_not_applicable_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ppe_not_applicable_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.ppe_not_applicable_id_seq OWNED BY public.ppe_not_applicable.id;


--
-- Name: ppe_observation_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ppe_observation_items (
    id bigint NOT NULL,
    observation_id bigint NOT NULL,
    ppe_name character varying(100) NOT NULL,
    worn boolean NOT NULL,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: ppe_observation_items_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.ppe_observation_items_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ppe_observation_items_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.ppe_observation_items_id_seq OWNED BY public.ppe_observation_items.id;


--
-- Name: ppe_observations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ppe_observations (
    id bigint NOT NULL,
    date date NOT NULL,
    area_id bigint NOT NULL,
    worker_id bigint NOT NULL,
    job character varying(255) NOT NULL,
    location character varying(255) NOT NULL,
    is_compliant boolean NOT NULL,
    is_unsafe_action boolean NOT NULL,
    unsafe_description text,
    note text,
    deletion_reason text,
    observer_id bigint,
    created_by bigint,
    updated_by bigint,
    source_key character varying(255),
    deleted_at timestamp(0) without time zone,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    plant_area_id bigint
);


--
-- Name: ppe_observations_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.ppe_observations_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ppe_observations_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.ppe_observations_id_seq OWNED BY public.ppe_observations.id;


--
-- Name: ppe_receipts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ppe_receipts (
    id bigint NOT NULL,
    date date NOT NULL,
    area_id bigint NOT NULL,
    ppe_item_id bigint NOT NULL,
    size character varying(30) DEFAULT ''::character varying NOT NULL,
    qty integer NOT NULL,
    received_by character varying(255) NOT NULL,
    supplier character varying(255),
    document_ref character varying(255),
    note text,
    source_key character varying(255),
    created_by bigint,
    updated_by bigint,
    deletion_reason text,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    deleted_at timestamp(0) without time zone,
    received_by_worker_id bigint,
    CONSTRAINT ppe_receipts_qty_positive CHECK ((qty > 0))
);


--
-- Name: ppe_receipts_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.ppe_receipts_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ppe_receipts_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.ppe_receipts_id_seq OWNED BY public.ppe_receipts.id;


--
-- Name: role_has_permissions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.role_has_permissions (
    permission_id bigint NOT NULL,
    role_id bigint NOT NULL
);


--
-- Name: roles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.roles (
    id bigint NOT NULL,
    name character varying(255) NOT NULL,
    guard_name character varying(255) NOT NULL,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: roles_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.roles_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: roles_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.roles_id_seq OWNED BY public.roles.id;


--
-- Name: safety_stats; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.safety_stats (
    id bigint NOT NULL,
    area_id bigint NOT NULL,
    period character varying(7) NOT NULL,
    man_hours numeric(14,2) NOT NULL,
    note text,
    created_by bigint,
    updated_by bigint,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: safety_stats_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.safety_stats_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: safety_stats_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.safety_stats_id_seq OWNED BY public.safety_stats.id;


--
-- Name: sap_entries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sap_entries (
    id bigint NOT NULL,
    contract_id bigint NOT NULL,
    area_id bigint NOT NULL,
    period character varying(7) NOT NULL,
    worker_id bigint NOT NULL,
    sap_position character varying(30) NOT NULL,
    frm_verification integer DEFAULT 0 NOT NULL,
    hse_meetings integer DEFAULT 0 NOT NULL,
    hse_inspections integer DEFAULT 0 NOT NULL,
    hse_observations integer,
    created_by bigint,
    updated_by bigint,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    deleted_at timestamp(0) without time zone
);


--
-- Name: sap_entries_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.sap_entries_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: sap_entries_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.sap_entries_id_seq OWNED BY public.sap_entries.id;


--
-- Name: sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sessions (
    id character varying(255) NOT NULL,
    user_id bigint,
    ip_address character varying(45),
    user_agent text,
    payload text NOT NULL,
    last_activity integer NOT NULL
);


--
-- Name: shared_equipment; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.shared_equipment (
    id bigint NOT NULL,
    area_id bigint NOT NULL,
    name character varying(150) NOT NULL,
    code character varying(40) NOT NULL,
    status character varying(10) DEFAULT 'Active'::character varying NOT NULL,
    notes text,
    deletion_reason text,
    created_by bigint,
    updated_by bigint,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    deleted_at timestamp(0) without time zone,
    category_id bigint
);


--
-- Name: shared_equipment_categories; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.shared_equipment_categories (
    id bigint NOT NULL,
    name character varying(100) NOT NULL,
    notes character varying(500),
    status character varying(10) DEFAULT 'Active'::character varying NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    deletion_reason text,
    created_by bigint,
    updated_by bigint,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    deleted_at timestamp(0) without time zone,
    CONSTRAINT shared_equipment_categories_status_check CHECK (((status)::text = ANY ((ARRAY['Active'::character varying, 'Inactive'::character varying])::text[])))
);


--
-- Name: shared_equipment_categories_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.shared_equipment_categories_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: shared_equipment_categories_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.shared_equipment_categories_id_seq OWNED BY public.shared_equipment_categories.id;


--
-- Name: shared_equipment_checks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.shared_equipment_checks (
    id bigint NOT NULL,
    shared_equipment_id bigint NOT NULL,
    area_id bigint NOT NULL,
    period character varying(7) NOT NULL,
    result character varying(20) NOT NULL,
    note character varying(500),
    checked_on date NOT NULL,
    created_by bigint,
    updated_by bigint,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    deleted_at timestamp(0) without time zone
);


--
-- Name: shared_equipment_checks_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.shared_equipment_checks_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: shared_equipment_checks_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.shared_equipment_checks_id_seq OWNED BY public.shared_equipment_checks.id;


--
-- Name: shared_equipment_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.shared_equipment_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: shared_equipment_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.shared_equipment_id_seq OWNED BY public.shared_equipment.id;


--
-- Name: shared_equipment_submissions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.shared_equipment_submissions (
    id bigint NOT NULL,
    area_id bigint NOT NULL,
    period character varying(7) NOT NULL,
    status character varying(10) DEFAULT 'draft'::character varying NOT NULL,
    submitted_at timestamp(0) without time zone,
    submitted_by bigint,
    note character varying(500),
    counts jsonb,
    snapshot jsonb,
    reopened_at timestamp(0) without time zone,
    reopen_reason text,
    created_by bigint,
    updated_by bigint,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    deleted_at timestamp(0) without time zone,
    CONSTRAINT shared_equipment_submissions_status_check CHECK (((status)::text = ANY ((ARRAY['draft'::character varying, 'submitted'::character varying])::text[])))
);


--
-- Name: shared_equipment_submissions_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.shared_equipment_submissions_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: shared_equipment_submissions_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.shared_equipment_submissions_id_seq OWNED BY public.shared_equipment_submissions.id;


--
-- Name: tbm_attendees; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tbm_attendees (
    id bigint NOT NULL,
    tbm_session_id bigint NOT NULL,
    worker_id bigint NOT NULL,
    created_by bigint,
    updated_by bigint,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    deleted_at timestamp(0) without time zone
);


--
-- Name: tbm_attendees_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.tbm_attendees_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: tbm_attendees_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.tbm_attendees_id_seq OWNED BY public.tbm_attendees.id;


--
-- Name: tbm_sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tbm_sessions (
    id bigint NOT NULL,
    number character varying(24) NOT NULL,
    date date NOT NULL,
    area_id bigint NOT NULL,
    topic character varying(200) NOT NULL,
    summary text,
    deletion_reason text,
    created_by bigint,
    updated_by bigint,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    deleted_at timestamp(0) without time zone,
    facilitator character varying(150) NOT NULL
);


--
-- Name: tbm_sessions_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.tbm_sessions_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: tbm_sessions_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.tbm_sessions_id_seq OWNED BY public.tbm_sessions.id;


--
-- Name: tech_activities; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tech_activities (
    id bigint NOT NULL,
    number character varying(20) NOT NULL,
    date date NOT NULL,
    area_id bigint NOT NULL,
    plant_area_id bigint NOT NULL,
    plant_note character varying(255),
    wo_number character varying(50),
    issue character varying(500) NOT NULL,
    action text NOT NULL,
    activity_category_id bigint NOT NULL,
    maintenance_class character varying(255) NOT NULL,
    priority character varying(255) NOT NULL,
    duration_hours numeric(5,1) NOT NULL,
    manpower smallint NOT NULL,
    status character varying(255) NOT NULL,
    notes text,
    inspection_id bigint,
    created_by bigint,
    updated_by bigint,
    deletion_reason text,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    deleted_at timestamp(0) without time zone,
    result text,
    notif bigint,
    CONSTRAINT tech_activities_duration_check CHECK ((((duration_hours >= 0.5) AND (duration_hours <= (24)::numeric)) AND (mod((duration_hours * (2)::numeric), (1)::numeric) = (0)::numeric))),
    CONSTRAINT tech_activities_maintenance_class_check CHECK (((maintenance_class)::text = ANY ((ARRAY['PM'::character varying, 'CM'::character varying])::text[]))),
    CONSTRAINT tech_activities_manpower_check CHECK ((manpower >= 1)),
    CONSTRAINT tech_activities_priority_check CHECK (((priority)::text = ANY ((ARRAY['Urgent'::character varying, 'High'::character varying, 'Medium'::character varying, 'Low'::character varying])::text[]))),
    CONSTRAINT tech_activities_status_check CHECK (((status)::text = ANY ((ARRAY['Planned'::character varying, 'In Progress'::character varying, 'Done'::character varying, 'Cancelled'::character varying])::text[])))
);


--
-- Name: tech_activities_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.tech_activities_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: tech_activities_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.tech_activities_id_seq OWNED BY public.tech_activities.id;


--
-- Name: tech_activity_crew; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tech_activity_crew (
    tech_activity_id bigint NOT NULL,
    worker_id bigint NOT NULL,
    "position" smallint DEFAULT '0'::smallint NOT NULL
);


--
-- Name: tech_activity_equipment; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tech_activity_equipment (
    tech_activity_id bigint NOT NULL,
    equipment_id bigint NOT NULL,
    "position" smallint DEFAULT '0'::smallint NOT NULL
);


--
-- Name: tech_doc_files; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tech_doc_files (
    id bigint NOT NULL,
    area_id bigint NOT NULL,
    folder_id bigint,
    name character varying(160) NOT NULL,
    disk character varying(30) NOT NULL,
    path character varying(255) NOT NULL,
    mime character varying(100) NOT NULL,
    size bigint NOT NULL,
    sha256 character(64) NOT NULL,
    created_by bigint,
    updated_by bigint,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    deleted_at timestamp(0) without time zone
);


--
-- Name: tech_doc_files_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.tech_doc_files_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: tech_doc_files_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.tech_doc_files_id_seq OWNED BY public.tech_doc_files.id;


--
-- Name: tech_doc_folders; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tech_doc_folders (
    id bigint NOT NULL,
    area_id bigint NOT NULL,
    parent_id bigint,
    name character varying(150) NOT NULL,
    created_by bigint,
    updated_by bigint,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    deleted_at timestamp(0) without time zone
);


--
-- Name: tech_doc_folders_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.tech_doc_folders_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: tech_doc_folders_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.tech_doc_folders_id_seq OWNED BY public.tech_doc_folders.id;


--
-- Name: tool_categories; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tool_categories (
    id bigint NOT NULL,
    name character varying(100) NOT NULL,
    notes character varying(500),
    status character varying(10) DEFAULT 'Active'::character varying NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    deletion_reason text,
    created_by bigint,
    updated_by bigint,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    deleted_at timestamp(0) without time zone,
    CONSTRAINT tool_categories_status_check CHECK (((status)::text = ANY ((ARRAY['Active'::character varying, 'Inactive'::character varying])::text[])))
);


--
-- Name: tool_categories_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.tool_categories_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: tool_categories_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.tool_categories_id_seq OWNED BY public.tool_categories.id;


--
-- Name: tool_inspection_rows; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tool_inspection_rows (
    id bigint NOT NULL,
    tool_inspection_id bigint NOT NULL,
    tool_template_item_id bigint,
    item_name character varying(150) NOT NULL,
    quantity smallint DEFAULT '1'::smallint NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    result character varying(20),
    remarks character varying(500),
    follow_up character varying(500),
    created_by bigint,
    updated_by bigint,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    deleted_at timestamp(0) without time zone,
    CONSTRAINT tool_inspection_rows_result_check CHECK (((result IS NULL) OR ((result)::text = ANY ((ARRAY['available'::character varying, 'not_available'::character varying, 'broken'::character varying])::text[]))))
);


--
-- Name: tool_inspection_rows_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.tool_inspection_rows_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: tool_inspection_rows_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.tool_inspection_rows_id_seq OWNED BY public.tool_inspection_rows.id;


--
-- Name: tool_inspections; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tool_inspections (
    id bigint NOT NULL,
    worker_id bigint NOT NULL,
    tool_template_id bigint NOT NULL,
    area_id bigint NOT NULL,
    period character varying(7) NOT NULL,
    status character varying(10) DEFAULT 'draft'::character varying NOT NULL,
    inspected_on date,
    inspected_by_worker_id bigint,
    note character varying(500),
    counts jsonb,
    snapshot jsonb,
    submitted_at timestamp(0) without time zone,
    submitted_by bigint,
    reopened_at timestamp(0) without time zone,
    reopen_reason text,
    created_by bigint,
    updated_by bigint,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    deleted_at timestamp(0) without time zone,
    CONSTRAINT tool_inspections_status_check CHECK (((status)::text = ANY ((ARRAY['draft'::character varying, 'submitted'::character varying])::text[])))
);


--
-- Name: tool_inspections_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.tool_inspections_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: tool_inspections_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.tool_inspections_id_seq OWNED BY public.tool_inspections.id;


--
-- Name: tool_issues; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tool_issues (
    id bigint NOT NULL,
    date date NOT NULL,
    area_id bigint NOT NULL,
    tool_id bigint NOT NULL,
    qty integer NOT NULL,
    worker_id bigint NOT NULL,
    reason character varying(10) NOT NULL,
    note text,
    source_key character varying(255),
    deletion_reason text,
    created_by bigint,
    updated_by bigint,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    deleted_at timestamp(0) without time zone,
    CONSTRAINT tool_issues_qty_positive CHECK ((qty > 0)),
    CONSTRAINT tool_issues_reason_check CHECK (((reason)::text = ANY ((ARRAY['New'::character varying, 'Damaged'::character varying, 'Lost'::character varying])::text[])))
);


--
-- Name: tool_issues_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.tool_issues_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: tool_issues_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.tool_issues_id_seq OWNED BY public.tool_issues.id;


--
-- Name: tool_receipts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tool_receipts (
    id bigint NOT NULL,
    date date NOT NULL,
    area_id bigint NOT NULL,
    tool_id bigint NOT NULL,
    qty integer NOT NULL,
    received_by character varying(255) NOT NULL,
    supplier character varying(255),
    note text,
    source_key character varying(255),
    deletion_reason text,
    created_by bigint,
    updated_by bigint,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    deleted_at timestamp(0) without time zone,
    received_by_worker_id bigint,
    CONSTRAINT tool_receipts_qty_positive CHECK ((qty > 0))
);


--
-- Name: tool_receipts_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.tool_receipts_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: tool_receipts_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.tool_receipts_id_seq OWNED BY public.tool_receipts.id;


--
-- Name: tool_template_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tool_template_items (
    id bigint NOT NULL,
    tool_template_id bigint NOT NULL,
    name character varying(150) NOT NULL,
    quantity smallint DEFAULT '1'::smallint NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    created_by bigint,
    updated_by bigint,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    deleted_at timestamp(0) without time zone,
    tool_id bigint,
    CONSTRAINT tool_template_items_quantity_check CHECK ((quantity >= 1))
);


--
-- Name: tool_template_items_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.tool_template_items_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: tool_template_items_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.tool_template_items_id_seq OWNED BY public.tool_template_items.id;


--
-- Name: tool_templates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tool_templates (
    id bigint NOT NULL,
    name character varying(150) NOT NULL,
    notes text,
    deletion_reason text,
    created_by bigint,
    updated_by bigint,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    deleted_at timestamp(0) without time zone
);


--
-- Name: tool_templates_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.tool_templates_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: tool_templates_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.tool_templates_id_seq OWNED BY public.tool_templates.id;


--
-- Name: tools; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tools (
    id bigint NOT NULL,
    tool_category_id bigint NOT NULL,
    name character varying(150) NOT NULL,
    code character varying(40),
    unit character varying(30) NOT NULL,
    min_stock integer DEFAULT 0 NOT NULL,
    status character varying(10) DEFAULT 'Active'::character varying NOT NULL,
    notes text,
    deletion_reason text,
    created_by bigint,
    updated_by bigint,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    deleted_at timestamp(0) without time zone,
    CONSTRAINT tools_status_check CHECK (((status)::text = ANY ((ARRAY['Active'::character varying, 'Inactive'::character varying])::text[])))
);


--
-- Name: tools_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.tools_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: tools_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.tools_id_seq OWNED BY public.tools.id;


--
-- Name: training_records; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.training_records (
    id bigint NOT NULL,
    worker_id bigint NOT NULL,
    training_id bigint NOT NULL,
    status character varying(255) NOT NULL,
    date date,
    result character varying(255),
    scheduled_date date,
    expiry_date date,
    provider character varying(255),
    note text,
    created_by bigint,
    updated_by bigint,
    deletion_reason text,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    deleted_at timestamp(0) without time zone,
    CONSTRAINT training_records_expiry_check CHECK (((expiry_date IS NULL) OR (expiry_date >= date))),
    CONSTRAINT training_records_result_check CHECK (((result)::text = ANY ((ARRAY['pass'::character varying, 'fail'::character varying])::text[]))),
    CONSTRAINT training_records_status_check CHECK (((status)::text = ANY ((ARRAY['done'::character varying, 'scheduled'::character varying, 'waiting'::character varying])::text[]))),
    CONSTRAINT training_records_status_fields_check CHECK (((((status)::text = 'done'::text) AND (date IS NOT NULL) AND (result IS NOT NULL) AND (scheduled_date IS NULL)) OR (((status)::text = 'scheduled'::text) AND (scheduled_date IS NOT NULL) AND (date IS NULL) AND (result IS NULL) AND (expiry_date IS NULL)) OR (((status)::text = 'waiting'::text) AND (date IS NULL) AND (result IS NULL) AND (scheduled_date IS NULL) AND (expiry_date IS NULL))))
);


--
-- Name: training_records_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.training_records_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: training_records_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.training_records_id_seq OWNED BY public.training_records.id;


--
-- Name: training_requirements; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.training_requirements (
    id bigint NOT NULL,
    training_id bigint NOT NULL,
    position_id bigint,
    worker_id bigint,
    is_required boolean DEFAULT true NOT NULL,
    created_by bigint,
    updated_by bigint,
    deletion_reason text,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    deleted_at timestamp(0) without time zone,
    CONSTRAINT training_requirements_target_check CHECK ((num_nonnulls(position_id, worker_id) = 1))
);


--
-- Name: training_requirements_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.training_requirements_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: training_requirements_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.training_requirements_id_seq OWNED BY public.training_requirements.id;


--
-- Name: trainings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.trainings (
    id bigint NOT NULL,
    name character varying(255) NOT NULL,
    "group" character varying(60) NOT NULL,
    validity_months smallint,
    note text,
    created_by bigint,
    updated_by bigint,
    deletion_reason text,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    deleted_at timestamp(0) without time zone,
    code character varying(30),
    sort_order smallint DEFAULT '0'::smallint NOT NULL
);


--
-- Name: trainings_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.trainings_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: trainings_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.trainings_id_seq OWNED BY public.trainings.id;


--
-- Name: user_areas; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_areas (
    user_id bigint NOT NULL,
    area_id bigint NOT NULL,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone
);


--
-- Name: users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.users (
    id bigint NOT NULL,
    name character varying(255) NOT NULL,
    email character varying(255) NOT NULL,
    email_verified_at timestamp(0) without time zone,
    password character varying(255) NOT NULL,
    remember_token character varying(100),
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    is_active boolean DEFAULT true NOT NULL,
    must_change_password boolean DEFAULT false NOT NULL,
    password_changed_at timestamp(0) without time zone,
    last_login_at timestamp(0) without time zone,
    created_by bigint,
    updated_by bigint,
    deleted_at timestamp(0) without time zone
);


--
-- Name: users_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.users_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: users_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.users_id_seq OWNED BY public.users.id;


--
-- Name: workers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workers (
    id bigint NOT NULL,
    uid character varying(255) NOT NULL,
    name character varying(255) NOT NULL,
    short_name character varying(255) NOT NULL,
    gender character varying(255) NOT NULL,
    domicile_ring character varying(255) NOT NULL,
    address text NOT NULL,
    join_date date NOT NULL,
    induction_date date,
    status character varying(255) DEFAULT 'Active'::character varying NOT NULL,
    end_date date,
    position_id bigint NOT NULL,
    area_id bigint NOT NULL,
    created_by bigint,
    updated_by bigint,
    deletion_reason text,
    created_at timestamp(0) without time zone,
    updated_at timestamp(0) without time zone,
    deleted_at timestamp(0) without time zone,
    CONSTRAINT workers_domicile_ring_check CHECK (((domicile_ring)::text = ANY ((ARRAY['Ring 1'::character varying, 'Ring 2'::character varying, 'Ring 3'::character varying, 'Ring 4'::character varying, 'Expat'::character varying])::text[]))),
    CONSTRAINT workers_gender_check CHECK (((gender)::text = ANY ((ARRAY['M'::character varying, 'F'::character varying])::text[]))),
    CONSTRAINT workers_status_check CHECK (((status)::text = ANY ((ARRAY['Active'::character varying, 'Resigned'::character varying, 'Inactive'::character varying])::text[]))),
    CONSTRAINT workers_status_dates_check CHECK (((((status)::text = 'Active'::text) AND (end_date IS NULL)) OR (((status)::text <> 'Active'::text) AND (end_date IS NOT NULL) AND (end_date >= join_date))))
);


--
-- Name: workers_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.workers_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: workers_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.workers_id_seq OWNED BY public.workers.id;


--
-- Name: activity_categories id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.activity_categories ALTER COLUMN id SET DEFAULT nextval('public.activity_categories_id_seq'::regclass);


--
-- Name: activity_log id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.activity_log ALTER COLUMN id SET DEFAULT nextval('public.activity_log_id_seq'::regclass);


--
-- Name: app_settings id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_settings ALTER COLUMN id SET DEFAULT nextval('public.app_settings_id_seq'::regclass);


--
-- Name: areas id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.areas ALTER COLUMN id SET DEFAULT nextval('public.areas_id_seq'::regclass);


--
-- Name: attachments id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.attachments ALTER COLUMN id SET DEFAULT nextval('public.attachments_id_seq'::regclass);


--
-- Name: checklist_items id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checklist_items ALTER COLUMN id SET DEFAULT nextval('public.checklist_items_id_seq'::regclass);


--
-- Name: checklist_templates id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checklist_templates ALTER COLUMN id SET DEFAULT nextval('public.checklist_templates_id_seq'::regclass);


--
-- Name: contracts id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contracts ALTER COLUMN id SET DEFAULT nextval('public.contracts_id_seq'::regclass);


--
-- Name: document_counters id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_counters ALTER COLUMN id SET DEFAULT nextval('public.document_counters_id_seq'::regclass);


--
-- Name: equipment id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.equipment ALTER COLUMN id SET DEFAULT nextval('public.equipment_id_seq'::regclass);


--
-- Name: failed_jobs id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.failed_jobs ALTER COLUMN id SET DEFAULT nextval('public.failed_jobs_id_seq'::regclass);


--
-- Name: incident_types id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.incident_types ALTER COLUMN id SET DEFAULT nextval('public.incident_types_id_seq'::regclass);


--
-- Name: incidents id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.incidents ALTER COLUMN id SET DEFAULT nextval('public.incidents_id_seq'::regclass);


--
-- Name: inspection_answers id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inspection_answers ALTER COLUMN id SET DEFAULT nextval('public.inspection_answers_id_seq'::regclass);


--
-- Name: inspections id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inspections ALTER COLUMN id SET DEFAULT nextval('public.inspections_id_seq'::regclass);


--
-- Name: instrument_types id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instrument_types ALTER COLUMN id SET DEFAULT nextval('public.instrument_types_id_seq'::regclass);


--
-- Name: jobs id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.jobs ALTER COLUMN id SET DEFAULT nextval('public.jobs_id_seq'::regclass);


--
-- Name: manpower_plans id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.manpower_plans ALTER COLUMN id SET DEFAULT nextval('public.manpower_plans_id_seq'::regclass);


--
-- Name: migrations id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.migrations ALTER COLUMN id SET DEFAULT nextval('public.migrations_id_seq'::regclass);


--
-- Name: mo_ptw id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mo_ptw ALTER COLUMN id SET DEFAULT nextval('public.mo_ptw_id_seq'::regclass);


--
-- Name: permissions id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.permissions ALTER COLUMN id SET DEFAULT nextval('public.permissions_id_seq'::regclass);


--
-- Name: personal_access_tokens id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.personal_access_tokens ALTER COLUMN id SET DEFAULT nextval('public.personal_access_tokens_id_seq'::regclass);


--
-- Name: plant_areas id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.plant_areas ALTER COLUMN id SET DEFAULT nextval('public.plant_areas_id_seq'::regclass);


--
-- Name: positions id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.positions ALTER COLUMN id SET DEFAULT nextval('public.positions_id_seq'::regclass);


--
-- Name: ppe_categories id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_categories ALTER COLUMN id SET DEFAULT nextval('public.ppe_categories_id_seq'::regclass);


--
-- Name: ppe_check_types id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_check_types ALTER COLUMN id SET DEFAULT nextval('public.ppe_check_types_id_seq'::regclass);


--
-- Name: ppe_criteria id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_criteria ALTER COLUMN id SET DEFAULT nextval('public.ppe_criteria_id_seq'::regclass);


--
-- Name: ppe_inspection_results id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_inspection_results ALTER COLUMN id SET DEFAULT nextval('public.ppe_inspection_results_id_seq'::regclass);


--
-- Name: ppe_inspection_workers id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_inspection_workers ALTER COLUMN id SET DEFAULT nextval('public.ppe_inspection_workers_id_seq'::regclass);


--
-- Name: ppe_inspections id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_inspections ALTER COLUMN id SET DEFAULT nextval('public.ppe_inspections_id_seq'::regclass);


--
-- Name: ppe_issues id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_issues ALTER COLUMN id SET DEFAULT nextval('public.ppe_issues_id_seq'::regclass);


--
-- Name: ppe_items id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_items ALTER COLUMN id SET DEFAULT nextval('public.ppe_items_id_seq'::regclass);


--
-- Name: ppe_not_applicable id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_not_applicable ALTER COLUMN id SET DEFAULT nextval('public.ppe_not_applicable_id_seq'::regclass);


--
-- Name: ppe_observation_items id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_observation_items ALTER COLUMN id SET DEFAULT nextval('public.ppe_observation_items_id_seq'::regclass);


--
-- Name: ppe_observations id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_observations ALTER COLUMN id SET DEFAULT nextval('public.ppe_observations_id_seq'::regclass);


--
-- Name: ppe_receipts id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_receipts ALTER COLUMN id SET DEFAULT nextval('public.ppe_receipts_id_seq'::regclass);


--
-- Name: roles id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.roles ALTER COLUMN id SET DEFAULT nextval('public.roles_id_seq'::regclass);


--
-- Name: safety_stats id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.safety_stats ALTER COLUMN id SET DEFAULT nextval('public.safety_stats_id_seq'::regclass);


--
-- Name: sap_entries id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sap_entries ALTER COLUMN id SET DEFAULT nextval('public.sap_entries_id_seq'::regclass);


--
-- Name: shared_equipment id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shared_equipment ALTER COLUMN id SET DEFAULT nextval('public.shared_equipment_id_seq'::regclass);


--
-- Name: shared_equipment_categories id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shared_equipment_categories ALTER COLUMN id SET DEFAULT nextval('public.shared_equipment_categories_id_seq'::regclass);


--
-- Name: shared_equipment_checks id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shared_equipment_checks ALTER COLUMN id SET DEFAULT nextval('public.shared_equipment_checks_id_seq'::regclass);


--
-- Name: shared_equipment_submissions id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shared_equipment_submissions ALTER COLUMN id SET DEFAULT nextval('public.shared_equipment_submissions_id_seq'::regclass);


--
-- Name: tbm_attendees id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tbm_attendees ALTER COLUMN id SET DEFAULT nextval('public.tbm_attendees_id_seq'::regclass);


--
-- Name: tbm_sessions id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tbm_sessions ALTER COLUMN id SET DEFAULT nextval('public.tbm_sessions_id_seq'::regclass);


--
-- Name: tech_activities id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tech_activities ALTER COLUMN id SET DEFAULT nextval('public.tech_activities_id_seq'::regclass);


--
-- Name: tech_doc_files id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tech_doc_files ALTER COLUMN id SET DEFAULT nextval('public.tech_doc_files_id_seq'::regclass);


--
-- Name: tech_doc_folders id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tech_doc_folders ALTER COLUMN id SET DEFAULT nextval('public.tech_doc_folders_id_seq'::regclass);


--
-- Name: tool_categories id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tool_categories ALTER COLUMN id SET DEFAULT nextval('public.tool_categories_id_seq'::regclass);


--
-- Name: tool_inspection_rows id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tool_inspection_rows ALTER COLUMN id SET DEFAULT nextval('public.tool_inspection_rows_id_seq'::regclass);


--
-- Name: tool_inspections id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tool_inspections ALTER COLUMN id SET DEFAULT nextval('public.tool_inspections_id_seq'::regclass);


--
-- Name: tool_issues id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tool_issues ALTER COLUMN id SET DEFAULT nextval('public.tool_issues_id_seq'::regclass);


--
-- Name: tool_receipts id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tool_receipts ALTER COLUMN id SET DEFAULT nextval('public.tool_receipts_id_seq'::regclass);


--
-- Name: tool_template_items id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tool_template_items ALTER COLUMN id SET DEFAULT nextval('public.tool_template_items_id_seq'::regclass);


--
-- Name: tool_templates id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tool_templates ALTER COLUMN id SET DEFAULT nextval('public.tool_templates_id_seq'::regclass);


--
-- Name: tools id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tools ALTER COLUMN id SET DEFAULT nextval('public.tools_id_seq'::regclass);


--
-- Name: training_records id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.training_records ALTER COLUMN id SET DEFAULT nextval('public.training_records_id_seq'::regclass);


--
-- Name: training_requirements id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.training_requirements ALTER COLUMN id SET DEFAULT nextval('public.training_requirements_id_seq'::regclass);


--
-- Name: trainings id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trainings ALTER COLUMN id SET DEFAULT nextval('public.trainings_id_seq'::regclass);


--
-- Name: users id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users ALTER COLUMN id SET DEFAULT nextval('public.users_id_seq'::regclass);


--
-- Name: workers id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workers ALTER COLUMN id SET DEFAULT nextval('public.workers_id_seq'::regclass);


--
-- Name: activity_categories activity_categories_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.activity_categories
    ADD CONSTRAINT activity_categories_pkey PRIMARY KEY (id);


--
-- Name: activity_log activity_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.activity_log
    ADD CONSTRAINT activity_log_pkey PRIMARY KEY (id);


--
-- Name: app_settings app_settings_key_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_settings
    ADD CONSTRAINT app_settings_key_unique UNIQUE (key);


--
-- Name: app_settings app_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_settings
    ADD CONSTRAINT app_settings_pkey PRIMARY KEY (id);


--
-- Name: areas areas_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.areas
    ADD CONSTRAINT areas_pkey PRIMARY KEY (id);


--
-- Name: attachments attachments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.attachments
    ADD CONSTRAINT attachments_pkey PRIMARY KEY (id);


--
-- Name: cache_locks cache_locks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cache_locks
    ADD CONSTRAINT cache_locks_pkey PRIMARY KEY (key);


--
-- Name: cache cache_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cache
    ADD CONSTRAINT cache_pkey PRIMARY KEY (key);


--
-- Name: checklist_items checklist_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checklist_items
    ADD CONSTRAINT checklist_items_pkey PRIMARY KEY (id);


--
-- Name: checklist_templates checklist_templates_area_id_version_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checklist_templates
    ADD CONSTRAINT checklist_templates_area_id_version_unique UNIQUE (area_id, version);


--
-- Name: checklist_templates checklist_templates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checklist_templates
    ADD CONSTRAINT checklist_templates_pkey PRIMARY KEY (id);


--
-- Name: contracts contracts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contracts
    ADD CONSTRAINT contracts_pkey PRIMARY KEY (id);


--
-- Name: document_counters document_counters_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_counters
    ADD CONSTRAINT document_counters_pkey PRIMARY KEY (id);


--
-- Name: document_counters document_counters_prefix_year_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_counters
    ADD CONSTRAINT document_counters_prefix_year_unique UNIQUE (prefix, year);


--
-- Name: equipment equipment_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.equipment
    ADD CONSTRAINT equipment_pkey PRIMARY KEY (id);


--
-- Name: failed_jobs failed_jobs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.failed_jobs
    ADD CONSTRAINT failed_jobs_pkey PRIMARY KEY (id);


--
-- Name: failed_jobs failed_jobs_uuid_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.failed_jobs
    ADD CONSTRAINT failed_jobs_uuid_unique UNIQUE (uuid);


--
-- Name: incident_types incident_types_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.incident_types
    ADD CONSTRAINT incident_types_pkey PRIMARY KEY (id);


--
-- Name: incident_workers incident_workers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.incident_workers
    ADD CONSTRAINT incident_workers_pkey PRIMARY KEY (incident_id, worker_id);


--
-- Name: incidents incidents_number_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.incidents
    ADD CONSTRAINT incidents_number_unique UNIQUE (number);


--
-- Name: incidents incidents_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.incidents
    ADD CONSTRAINT incidents_pkey PRIMARY KEY (id);


--
-- Name: inspection_answers inspection_answers_inspection_id_checklist_item_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inspection_answers
    ADD CONSTRAINT inspection_answers_inspection_id_checklist_item_id_unique UNIQUE (inspection_id, checklist_item_id);


--
-- Name: inspection_answers inspection_answers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inspection_answers
    ADD CONSTRAINT inspection_answers_pkey PRIMARY KEY (id);


--
-- Name: inspection_equipment inspection_equipment_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inspection_equipment
    ADD CONSTRAINT inspection_equipment_pkey PRIMARY KEY (inspection_id, equipment_id);


--
-- Name: inspections inspections_number_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inspections
    ADD CONSTRAINT inspections_number_unique UNIQUE (number);


--
-- Name: inspections inspections_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inspections
    ADD CONSTRAINT inspections_pkey PRIMARY KEY (id);


--
-- Name: instrument_types instrument_types_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instrument_types
    ADD CONSTRAINT instrument_types_pkey PRIMARY KEY (id);


--
-- Name: job_batches job_batches_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.job_batches
    ADD CONSTRAINT job_batches_pkey PRIMARY KEY (id);


--
-- Name: jobs jobs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.jobs
    ADD CONSTRAINT jobs_pkey PRIMARY KEY (id);


--
-- Name: manpower_plans manpower_plans_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.manpower_plans
    ADD CONSTRAINT manpower_plans_pkey PRIMARY KEY (id);


--
-- Name: migrations migrations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.migrations
    ADD CONSTRAINT migrations_pkey PRIMARY KEY (id);


--
-- Name: mo_ptw mo_ptw_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mo_ptw
    ADD CONSTRAINT mo_ptw_pkey PRIMARY KEY (id);


--
-- Name: model_has_permissions model_has_permissions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.model_has_permissions
    ADD CONSTRAINT model_has_permissions_pkey PRIMARY KEY (permission_id, model_id, model_type);


--
-- Name: model_has_roles model_has_roles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.model_has_roles
    ADD CONSTRAINT model_has_roles_pkey PRIMARY KEY (role_id, model_id, model_type);


--
-- Name: password_reset_tokens password_reset_tokens_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.password_reset_tokens
    ADD CONSTRAINT password_reset_tokens_pkey PRIMARY KEY (email);


--
-- Name: permissions permissions_name_guard_name_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.permissions
    ADD CONSTRAINT permissions_name_guard_name_unique UNIQUE (name, guard_name);


--
-- Name: permissions permissions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.permissions
    ADD CONSTRAINT permissions_pkey PRIMARY KEY (id);


--
-- Name: personal_access_tokens personal_access_tokens_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.personal_access_tokens
    ADD CONSTRAINT personal_access_tokens_pkey PRIMARY KEY (id);


--
-- Name: personal_access_tokens personal_access_tokens_token_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.personal_access_tokens
    ADD CONSTRAINT personal_access_tokens_token_unique UNIQUE (token);


--
-- Name: plant_areas plant_areas_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.plant_areas
    ADD CONSTRAINT plant_areas_pkey PRIMARY KEY (id);


--
-- Name: positions positions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.positions
    ADD CONSTRAINT positions_pkey PRIMARY KEY (id);


--
-- Name: ppe_categories ppe_categories_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_categories
    ADD CONSTRAINT ppe_categories_pkey PRIMARY KEY (id);


--
-- Name: ppe_check_types ppe_check_types_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_check_types
    ADD CONSTRAINT ppe_check_types_pkey PRIMARY KEY (id);


--
-- Name: ppe_criteria ppe_criteria_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_criteria
    ADD CONSTRAINT ppe_criteria_pkey PRIMARY KEY (id);


--
-- Name: ppe_inspection_results ppe_inspection_cell_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_inspection_results
    ADD CONSTRAINT ppe_inspection_cell_unique UNIQUE (ppe_inspection_id, ppe_criterion_id, worker_id);


--
-- Name: ppe_inspection_results ppe_inspection_results_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_inspection_results
    ADD CONSTRAINT ppe_inspection_results_pkey PRIMARY KEY (id);


--
-- Name: ppe_inspection_workers ppe_inspection_workers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_inspection_workers
    ADD CONSTRAINT ppe_inspection_workers_pkey PRIMARY KEY (id);


--
-- Name: ppe_inspection_workers ppe_inspection_workers_ppe_inspection_id_worker_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_inspection_workers
    ADD CONSTRAINT ppe_inspection_workers_ppe_inspection_id_worker_id_unique UNIQUE (ppe_inspection_id, worker_id);


--
-- Name: ppe_inspections ppe_inspections_area_id_period_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_inspections
    ADD CONSTRAINT ppe_inspections_area_id_period_unique UNIQUE (area_id, period);


--
-- Name: ppe_inspections ppe_inspections_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_inspections
    ADD CONSTRAINT ppe_inspections_pkey PRIMARY KEY (id);


--
-- Name: ppe_issues ppe_issues_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_issues
    ADD CONSTRAINT ppe_issues_pkey PRIMARY KEY (id);


--
-- Name: ppe_issues ppe_issues_source_key_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_issues
    ADD CONSTRAINT ppe_issues_source_key_unique UNIQUE (source_key);


--
-- Name: ppe_items ppe_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_items
    ADD CONSTRAINT ppe_items_pkey PRIMARY KEY (id);


--
-- Name: ppe_not_applicable ppe_not_applicable_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_not_applicable
    ADD CONSTRAINT ppe_not_applicable_pkey PRIMARY KEY (id);


--
-- Name: ppe_not_applicable ppe_not_applicable_worker_id_ppe_item_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_not_applicable
    ADD CONSTRAINT ppe_not_applicable_worker_id_ppe_item_id_unique UNIQUE (worker_id, ppe_item_id);


--
-- Name: ppe_observation_items ppe_observation_items_observation_id_ppe_name_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_observation_items
    ADD CONSTRAINT ppe_observation_items_observation_id_ppe_name_unique UNIQUE (observation_id, ppe_name);


--
-- Name: ppe_observation_items ppe_observation_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_observation_items
    ADD CONSTRAINT ppe_observation_items_pkey PRIMARY KEY (id);


--
-- Name: ppe_observations ppe_observations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_observations
    ADD CONSTRAINT ppe_observations_pkey PRIMARY KEY (id);


--
-- Name: ppe_observations ppe_observations_source_key_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_observations
    ADD CONSTRAINT ppe_observations_source_key_unique UNIQUE (source_key);


--
-- Name: ppe_receipts ppe_receipts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_receipts
    ADD CONSTRAINT ppe_receipts_pkey PRIMARY KEY (id);


--
-- Name: ppe_receipts ppe_receipts_source_key_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_receipts
    ADD CONSTRAINT ppe_receipts_source_key_unique UNIQUE (source_key);


--
-- Name: role_has_permissions role_has_permissions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.role_has_permissions
    ADD CONSTRAINT role_has_permissions_pkey PRIMARY KEY (permission_id, role_id);


--
-- Name: roles roles_name_guard_name_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.roles
    ADD CONSTRAINT roles_name_guard_name_unique UNIQUE (name, guard_name);


--
-- Name: roles roles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.roles
    ADD CONSTRAINT roles_pkey PRIMARY KEY (id);


--
-- Name: safety_stats safety_stats_area_id_period_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.safety_stats
    ADD CONSTRAINT safety_stats_area_id_period_unique UNIQUE (area_id, period);


--
-- Name: safety_stats safety_stats_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.safety_stats
    ADD CONSTRAINT safety_stats_pkey PRIMARY KEY (id);


--
-- Name: sap_entries sap_entries_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sap_entries
    ADD CONSTRAINT sap_entries_pkey PRIMARY KEY (id);


--
-- Name: sessions sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sessions
    ADD CONSTRAINT sessions_pkey PRIMARY KEY (id);


--
-- Name: shared_equipment_categories shared_equipment_categories_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shared_equipment_categories
    ADD CONSTRAINT shared_equipment_categories_pkey PRIMARY KEY (id);


--
-- Name: shared_equipment_checks shared_equipment_checks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shared_equipment_checks
    ADD CONSTRAINT shared_equipment_checks_pkey PRIMARY KEY (id);


--
-- Name: shared_equipment shared_equipment_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shared_equipment
    ADD CONSTRAINT shared_equipment_pkey PRIMARY KEY (id);


--
-- Name: shared_equipment_submissions shared_equipment_submissions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shared_equipment_submissions
    ADD CONSTRAINT shared_equipment_submissions_pkey PRIMARY KEY (id);


--
-- Name: tbm_attendees tbm_attendees_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tbm_attendees
    ADD CONSTRAINT tbm_attendees_pkey PRIMARY KEY (id);


--
-- Name: tbm_attendees tbm_attendees_tbm_session_id_worker_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tbm_attendees
    ADD CONSTRAINT tbm_attendees_tbm_session_id_worker_id_unique UNIQUE (tbm_session_id, worker_id);


--
-- Name: tbm_sessions tbm_sessions_number_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tbm_sessions
    ADD CONSTRAINT tbm_sessions_number_unique UNIQUE (number);


--
-- Name: tbm_sessions tbm_sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tbm_sessions
    ADD CONSTRAINT tbm_sessions_pkey PRIMARY KEY (id);


--
-- Name: tech_activities tech_activities_number_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tech_activities
    ADD CONSTRAINT tech_activities_number_unique UNIQUE (number);


--
-- Name: tech_activities tech_activities_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tech_activities
    ADD CONSTRAINT tech_activities_pkey PRIMARY KEY (id);


--
-- Name: tech_activity_crew tech_activity_crew_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tech_activity_crew
    ADD CONSTRAINT tech_activity_crew_pkey PRIMARY KEY (tech_activity_id, worker_id);


--
-- Name: tech_activity_equipment tech_activity_equipment_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tech_activity_equipment
    ADD CONSTRAINT tech_activity_equipment_pkey PRIMARY KEY (tech_activity_id, equipment_id);


--
-- Name: tech_doc_files tech_doc_files_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tech_doc_files
    ADD CONSTRAINT tech_doc_files_pkey PRIMARY KEY (id);


--
-- Name: tech_doc_folders tech_doc_folders_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tech_doc_folders
    ADD CONSTRAINT tech_doc_folders_pkey PRIMARY KEY (id);


--
-- Name: tool_categories tool_categories_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tool_categories
    ADD CONSTRAINT tool_categories_pkey PRIMARY KEY (id);


--
-- Name: tool_inspection_rows tool_inspection_rows_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tool_inspection_rows
    ADD CONSTRAINT tool_inspection_rows_pkey PRIMARY KEY (id);


--
-- Name: tool_inspections tool_inspections_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tool_inspections
    ADD CONSTRAINT tool_inspections_pkey PRIMARY KEY (id);


--
-- Name: tool_issues tool_issues_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tool_issues
    ADD CONSTRAINT tool_issues_pkey PRIMARY KEY (id);


--
-- Name: tool_issues tool_issues_source_key_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tool_issues
    ADD CONSTRAINT tool_issues_source_key_unique UNIQUE (source_key);


--
-- Name: tool_receipts tool_receipts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tool_receipts
    ADD CONSTRAINT tool_receipts_pkey PRIMARY KEY (id);


--
-- Name: tool_receipts tool_receipts_source_key_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tool_receipts
    ADD CONSTRAINT tool_receipts_source_key_unique UNIQUE (source_key);


--
-- Name: tool_template_items tool_template_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tool_template_items
    ADD CONSTRAINT tool_template_items_pkey PRIMARY KEY (id);


--
-- Name: tool_templates tool_templates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tool_templates
    ADD CONSTRAINT tool_templates_pkey PRIMARY KEY (id);


--
-- Name: tools tools_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tools
    ADD CONSTRAINT tools_pkey PRIMARY KEY (id);


--
-- Name: training_records training_records_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.training_records
    ADD CONSTRAINT training_records_pkey PRIMARY KEY (id);


--
-- Name: training_requirements training_requirements_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.training_requirements
    ADD CONSTRAINT training_requirements_pkey PRIMARY KEY (id);


--
-- Name: trainings trainings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trainings
    ADD CONSTRAINT trainings_pkey PRIMARY KEY (id);


--
-- Name: user_areas user_areas_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_areas
    ADD CONSTRAINT user_areas_pkey PRIMARY KEY (user_id, area_id);


--
-- Name: users users_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);


--
-- Name: workers workers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workers
    ADD CONSTRAINT workers_pkey PRIMARY KEY (id);


--
-- Name: activity_categories_name_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX activity_categories_name_unique ON public.activity_categories USING btree (lower((name)::text));


--
-- Name: activity_log_created_at_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX activity_log_created_at_index ON public.activity_log USING btree (created_at);


--
-- Name: activity_log_log_name_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX activity_log_log_name_index ON public.activity_log USING btree (log_name);


--
-- Name: areas_code_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX areas_code_unique ON public.areas USING btree (lower((code)::text));


--
-- Name: attachments_attachable_type_attachable_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX attachments_attachable_type_attachable_id_index ON public.attachments USING btree (attachable_type, attachable_id);


--
-- Name: cache_expiration_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX cache_expiration_index ON public.cache USING btree (expiration);


--
-- Name: cache_locks_expiration_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX cache_locks_expiration_index ON public.cache_locks USING btree (expiration);


--
-- Name: causer; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX causer ON public.activity_log USING btree (causer_type, causer_id);


--
-- Name: checklist_items_checklist_template_id_sort_order_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX checklist_items_checklist_template_id_sort_order_index ON public.checklist_items USING btree (checklist_template_id, sort_order);


--
-- Name: checklist_templates_one_draft; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX checklist_templates_one_draft ON public.checklist_templates USING btree (area_id) WHERE (((status)::text = 'Draft'::text) AND (deleted_at IS NULL));


--
-- Name: checklist_templates_one_published; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX checklist_templates_one_published ON public.checklist_templates USING btree (area_id) WHERE (((status)::text = 'Published'::text) AND (deleted_at IS NULL));


--
-- Name: contracts_number_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX contracts_number_unique ON public.contracts USING btree (lower((number)::text));


--
-- Name: equipment_area_id_status_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX equipment_area_id_status_index ON public.equipment USING btree (area_id, status);


--
-- Name: equipment_tag_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX equipment_tag_unique ON public.equipment USING btree (lower((tag)::text));


--
-- Name: incident_types_name_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX incident_types_name_unique ON public.incident_types USING btree (lower((name)::text));


--
-- Name: incidents_area_id_date_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX incidents_area_id_date_index ON public.incidents USING btree (area_id, date);


--
-- Name: inspections_area_id_date_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX inspections_area_id_date_index ON public.inspections USING btree (area_id, date);


--
-- Name: instrument_types_name_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX instrument_types_name_unique ON public.instrument_types USING btree (lower((name)::text));


--
-- Name: jobs_queue_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX jobs_queue_index ON public.jobs USING btree (queue);


--
-- Name: manpower_plans_contract_period_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX manpower_plans_contract_period_unique ON public.manpower_plans USING btree (contract_id, period) WHERE (deleted_at IS NULL);


--
-- Name: mo_ptw_area_id_mo_date_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX mo_ptw_area_id_mo_date_index ON public.mo_ptw USING btree (area_id, mo_date);


--
-- Name: mo_ptw_ptw_closed_valid_to_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX mo_ptw_ptw_closed_valid_to_index ON public.mo_ptw USING btree (ptw_closed, valid_to);


--
-- Name: model_has_permissions_model_id_model_type_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX model_has_permissions_model_id_model_type_index ON public.model_has_permissions USING btree (model_id, model_type);


--
-- Name: model_has_roles_model_id_model_type_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX model_has_roles_model_id_model_type_index ON public.model_has_roles USING btree (model_id, model_type);


--
-- Name: personal_access_tokens_expires_at_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX personal_access_tokens_expires_at_index ON public.personal_access_tokens USING btree (expires_at);


--
-- Name: personal_access_tokens_tokenable_type_tokenable_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX personal_access_tokens_tokenable_type_tokenable_id_index ON public.personal_access_tokens USING btree (tokenable_type, tokenable_id);


--
-- Name: plant_areas_name_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX plant_areas_name_unique ON public.plant_areas USING btree (lower((name)::text));


--
-- Name: positions_name_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX positions_name_unique ON public.positions USING btree (lower((name)::text));


--
-- Name: ppe_categories_name_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX ppe_categories_name_unique ON public.ppe_categories USING btree (lower((name)::text));


--
-- Name: ppe_check_types_name_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX ppe_check_types_name_unique ON public.ppe_check_types USING btree (lower((name)::text));


--
-- Name: ppe_criteria_ppe_check_type_id_sort_order_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ppe_criteria_ppe_check_type_id_sort_order_index ON public.ppe_criteria USING btree (ppe_check_type_id, sort_order);


--
-- Name: ppe_inspection_results_worker_id_ppe_check_type_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ppe_inspection_results_worker_id_ppe_check_type_id_index ON public.ppe_inspection_results USING btree (worker_id, ppe_check_type_id);


--
-- Name: ppe_issues_area_id_date_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ppe_issues_area_id_date_index ON public.ppe_issues USING btree (area_id, date);


--
-- Name: ppe_issues_area_id_ppe_item_id_size_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ppe_issues_area_id_ppe_item_id_size_index ON public.ppe_issues USING btree (area_id, ppe_item_id, size);


--
-- Name: ppe_items_name_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX ppe_items_name_unique ON public.ppe_items USING btree (lower((name)::text));


--
-- Name: ppe_observations_area_id_date_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ppe_observations_area_id_date_index ON public.ppe_observations USING btree (area_id, date);


--
-- Name: ppe_observations_worker_id_date_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ppe_observations_worker_id_date_index ON public.ppe_observations USING btree (worker_id, date);


--
-- Name: ppe_receipts_area_id_date_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ppe_receipts_area_id_date_index ON public.ppe_receipts USING btree (area_id, date);


--
-- Name: ppe_receipts_area_id_ppe_item_id_size_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ppe_receipts_area_id_ppe_item_id_size_index ON public.ppe_receipts USING btree (area_id, ppe_item_id, size);


--
-- Name: sap_entries_contract_id_period_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sap_entries_contract_id_period_index ON public.sap_entries USING btree (contract_id, period);


--
-- Name: sap_entries_contract_period_worker_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX sap_entries_contract_period_worker_unique ON public.sap_entries USING btree (contract_id, period, worker_id) WHERE (deleted_at IS NULL);


--
-- Name: sessions_last_activity_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sessions_last_activity_index ON public.sessions USING btree (last_activity);


--
-- Name: sessions_user_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sessions_user_id_index ON public.sessions USING btree (user_id);


--
-- Name: shared_equipment_area_code_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX shared_equipment_area_code_unique ON public.shared_equipment USING btree (area_id, lower((code)::text)) WHERE (deleted_at IS NULL);


--
-- Name: shared_equipment_area_id_category_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX shared_equipment_area_id_category_id_index ON public.shared_equipment USING btree (area_id, category_id);


--
-- Name: shared_equipment_categories_name_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX shared_equipment_categories_name_unique ON public.shared_equipment_categories USING btree (lower((name)::text)) WHERE (deleted_at IS NULL);


--
-- Name: shared_equipment_checks_area_id_period_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX shared_equipment_checks_area_id_period_index ON public.shared_equipment_checks USING btree (area_id, period);


--
-- Name: shared_equipment_checks_item_period_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX shared_equipment_checks_item_period_unique ON public.shared_equipment_checks USING btree (shared_equipment_id, period) WHERE (deleted_at IS NULL);


--
-- Name: shared_equipment_submissions_area_id_period_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX shared_equipment_submissions_area_id_period_index ON public.shared_equipment_submissions USING btree (area_id, period);


--
-- Name: shared_equipment_submissions_area_period_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX shared_equipment_submissions_area_period_unique ON public.shared_equipment_submissions USING btree (area_id, period) WHERE (deleted_at IS NULL);


--
-- Name: shared_equipment_submissions_period_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX shared_equipment_submissions_period_index ON public.shared_equipment_submissions USING btree (period);


--
-- Name: subject; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX subject ON public.activity_log USING btree (subject_type, subject_id);


--
-- Name: tbm_attendees_worker_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tbm_attendees_worker_id_index ON public.tbm_attendees USING btree (worker_id);


--
-- Name: tbm_sessions_area_id_date_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tbm_sessions_area_id_date_index ON public.tbm_sessions USING btree (area_id, date);


--
-- Name: tbm_sessions_area_lower_topic_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tbm_sessions_area_lower_topic_index ON public.tbm_sessions USING btree (area_id, lower((topic)::text));


--
-- Name: tech_activities_activity_category_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tech_activities_activity_category_id_index ON public.tech_activities USING btree (activity_category_id);


--
-- Name: tech_activities_area_id_date_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tech_activities_area_id_date_index ON public.tech_activities USING btree (area_id, date);


--
-- Name: tech_activities_date_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tech_activities_date_index ON public.tech_activities USING btree (date);


--
-- Name: tech_activities_notif_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tech_activities_notif_index ON public.tech_activities USING btree (notif);


--
-- Name: tech_activities_plant_area_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tech_activities_plant_area_id_index ON public.tech_activities USING btree (plant_area_id);


--
-- Name: tech_activities_status_date_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tech_activities_status_date_index ON public.tech_activities USING btree (status, date);


--
-- Name: tech_activity_crew_worker_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tech_activity_crew_worker_id_index ON public.tech_activity_crew USING btree (worker_id);


--
-- Name: tech_activity_equipment_equipment_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tech_activity_equipment_equipment_id_index ON public.tech_activity_equipment USING btree (equipment_id);


--
-- Name: tech_doc_files_area_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tech_doc_files_area_id_index ON public.tech_doc_files USING btree (area_id);


--
-- Name: tech_doc_files_folder_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tech_doc_files_folder_id_index ON public.tech_doc_files USING btree (folder_id);


--
-- Name: tech_doc_files_name_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX tech_doc_files_name_unique ON public.tech_doc_files USING btree (area_id, COALESCE(folder_id, (0)::bigint), lower((name)::text)) WHERE (deleted_at IS NULL);


--
-- Name: tech_doc_folders_area_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tech_doc_folders_area_id_index ON public.tech_doc_folders USING btree (area_id);


--
-- Name: tech_doc_folders_name_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX tech_doc_folders_name_unique ON public.tech_doc_folders USING btree (area_id, COALESCE(parent_id, (0)::bigint), lower((name)::text)) WHERE (deleted_at IS NULL);


--
-- Name: tech_doc_folders_parent_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tech_doc_folders_parent_id_index ON public.tech_doc_folders USING btree (parent_id);


--
-- Name: tool_categories_name_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX tool_categories_name_unique ON public.tool_categories USING btree (lower((name)::text)) WHERE (deleted_at IS NULL);


--
-- Name: tool_inspection_rows_tool_inspection_id_sort_order_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tool_inspection_rows_tool_inspection_id_sort_order_index ON public.tool_inspection_rows USING btree (tool_inspection_id, sort_order);


--
-- Name: tool_inspections_area_id_period_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tool_inspections_area_id_period_index ON public.tool_inspections USING btree (area_id, period);


--
-- Name: tool_inspections_period_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tool_inspections_period_index ON public.tool_inspections USING btree (period);


--
-- Name: tool_inspections_worker_period_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX tool_inspections_worker_period_unique ON public.tool_inspections USING btree (worker_id, period) WHERE (deleted_at IS NULL);


--
-- Name: tool_issues_area_id_date_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tool_issues_area_id_date_index ON public.tool_issues USING btree (area_id, date);


--
-- Name: tool_issues_area_id_tool_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tool_issues_area_id_tool_id_index ON public.tool_issues USING btree (area_id, tool_id);


--
-- Name: tool_receipts_area_id_date_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tool_receipts_area_id_date_index ON public.tool_receipts USING btree (area_id, date);


--
-- Name: tool_receipts_area_id_tool_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tool_receipts_area_id_tool_id_index ON public.tool_receipts USING btree (area_id, tool_id);


--
-- Name: tool_template_items_tool_template_id_sort_order_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tool_template_items_tool_template_id_sort_order_index ON public.tool_template_items USING btree (tool_template_id, sort_order);


--
-- Name: tool_templates_name_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX tool_templates_name_unique ON public.tool_templates USING btree (lower((name)::text)) WHERE (deleted_at IS NULL);


--
-- Name: tools_code_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX tools_code_unique ON public.tools USING btree (lower((code)::text)) WHERE ((deleted_at IS NULL) AND (code IS NOT NULL));


--
-- Name: tools_name_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX tools_name_unique ON public.tools USING btree (lower((name)::text)) WHERE (deleted_at IS NULL);


--
-- Name: tools_tool_category_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tools_tool_category_id_index ON public.tools USING btree (tool_category_id);


--
-- Name: training_records_date_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX training_records_date_index ON public.training_records USING btree (date);


--
-- Name: training_records_status_scheduled_date_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX training_records_status_scheduled_date_index ON public.training_records USING btree (status, scheduled_date);


--
-- Name: training_records_training_id_status_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX training_records_training_id_status_index ON public.training_records USING btree (training_id, status);


--
-- Name: training_records_worker_id_training_id_status_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX training_records_worker_id_training_id_status_index ON public.training_records USING btree (worker_id, training_id, status);


--
-- Name: training_requirements_position_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX training_requirements_position_unique ON public.training_requirements USING btree (position_id, training_id) WHERE ((position_id IS NOT NULL) AND (deleted_at IS NULL));


--
-- Name: training_requirements_worker_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX training_requirements_worker_id_index ON public.training_requirements USING btree (worker_id);


--
-- Name: training_requirements_worker_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX training_requirements_worker_unique ON public.training_requirements USING btree (worker_id, training_id) WHERE ((worker_id IS NOT NULL) AND (deleted_at IS NULL));


--
-- Name: trainings_code_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX trainings_code_unique ON public.trainings USING btree (lower((code)::text)) WHERE ((deleted_at IS NULL) AND (code IS NOT NULL));


--
-- Name: trainings_name_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX trainings_name_unique ON public.trainings USING btree (lower((name)::text));


--
-- Name: user_areas_area_id_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX user_areas_area_id_index ON public.user_areas USING btree (area_id);


--
-- Name: users_email_lower_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX users_email_lower_unique ON public.users USING btree (lower((email)::text)) WHERE (deleted_at IS NULL);


--
-- Name: workers_area_id_status_index; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX workers_area_id_status_index ON public.workers USING btree (area_id, status);


--
-- Name: workers_uid_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX workers_uid_unique ON public.workers USING btree (lower((uid)::text));


--
-- Name: activity_categories activity_categories_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.activity_categories
    ADD CONSTRAINT activity_categories_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: activity_categories activity_categories_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.activity_categories
    ADD CONSTRAINT activity_categories_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: app_settings app_settings_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_settings
    ADD CONSTRAINT app_settings_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: app_settings app_settings_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_settings
    ADD CONSTRAINT app_settings_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: areas areas_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.areas
    ADD CONSTRAINT areas_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: areas areas_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.areas
    ADD CONSTRAINT areas_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: attachments attachments_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.attachments
    ADD CONSTRAINT attachments_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: attachments attachments_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.attachments
    ADD CONSTRAINT attachments_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: checklist_items checklist_items_checklist_template_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checklist_items
    ADD CONSTRAINT checklist_items_checklist_template_id_foreign FOREIGN KEY (checklist_template_id) REFERENCES public.checklist_templates(id) ON DELETE CASCADE;


--
-- Name: checklist_items checklist_items_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checklist_items
    ADD CONSTRAINT checklist_items_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: checklist_items checklist_items_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checklist_items
    ADD CONSTRAINT checklist_items_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: checklist_templates checklist_templates_area_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checklist_templates
    ADD CONSTRAINT checklist_templates_area_id_foreign FOREIGN KEY (area_id) REFERENCES public.areas(id) ON DELETE RESTRICT;


--
-- Name: checklist_templates checklist_templates_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checklist_templates
    ADD CONSTRAINT checklist_templates_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: checklist_templates checklist_templates_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checklist_templates
    ADD CONSTRAINT checklist_templates_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: contracts contracts_area_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contracts
    ADD CONSTRAINT contracts_area_id_foreign FOREIGN KEY (area_id) REFERENCES public.areas(id) ON DELETE RESTRICT;


--
-- Name: contracts contracts_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contracts
    ADD CONSTRAINT contracts_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: contracts contracts_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contracts
    ADD CONSTRAINT contracts_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: equipment equipment_area_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.equipment
    ADD CONSTRAINT equipment_area_id_foreign FOREIGN KEY (area_id) REFERENCES public.areas(id) ON DELETE RESTRICT;


--
-- Name: equipment equipment_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.equipment
    ADD CONSTRAINT equipment_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: equipment equipment_instrument_type_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.equipment
    ADD CONSTRAINT equipment_instrument_type_id_foreign FOREIGN KEY (instrument_type_id) REFERENCES public.instrument_types(id) ON DELETE RESTRICT;


--
-- Name: equipment equipment_plant_area_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.equipment
    ADD CONSTRAINT equipment_plant_area_id_foreign FOREIGN KEY (plant_area_id) REFERENCES public.plant_areas(id) ON DELETE RESTRICT;


--
-- Name: equipment equipment_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.equipment
    ADD CONSTRAINT equipment_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: incident_types incident_types_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.incident_types
    ADD CONSTRAINT incident_types_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: incident_types incident_types_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.incident_types
    ADD CONSTRAINT incident_types_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: incident_workers incident_workers_incident_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.incident_workers
    ADD CONSTRAINT incident_workers_incident_id_foreign FOREIGN KEY (incident_id) REFERENCES public.incidents(id) ON DELETE CASCADE;


--
-- Name: incident_workers incident_workers_worker_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.incident_workers
    ADD CONSTRAINT incident_workers_worker_id_foreign FOREIGN KEY (worker_id) REFERENCES public.workers(id) ON DELETE RESTRICT;


--
-- Name: incidents incidents_area_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.incidents
    ADD CONSTRAINT incidents_area_id_foreign FOREIGN KEY (area_id) REFERENCES public.areas(id) ON DELETE RESTRICT;


--
-- Name: incidents incidents_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.incidents
    ADD CONSTRAINT incidents_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: incidents incidents_incident_type_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.incidents
    ADD CONSTRAINT incidents_incident_type_id_foreign FOREIGN KEY (incident_type_id) REFERENCES public.incident_types(id) ON DELETE RESTRICT;


--
-- Name: incidents incidents_plant_area_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.incidents
    ADD CONSTRAINT incidents_plant_area_id_foreign FOREIGN KEY (plant_area_id) REFERENCES public.plant_areas(id) ON DELETE SET NULL;


--
-- Name: incidents incidents_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.incidents
    ADD CONSTRAINT incidents_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: inspection_answers inspection_answers_checklist_item_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inspection_answers
    ADD CONSTRAINT inspection_answers_checklist_item_id_foreign FOREIGN KEY (checklist_item_id) REFERENCES public.checklist_items(id) ON DELETE RESTRICT;


--
-- Name: inspection_answers inspection_answers_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inspection_answers
    ADD CONSTRAINT inspection_answers_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: inspection_answers inspection_answers_inspection_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inspection_answers
    ADD CONSTRAINT inspection_answers_inspection_id_foreign FOREIGN KEY (inspection_id) REFERENCES public.inspections(id) ON DELETE CASCADE;


--
-- Name: inspection_answers inspection_answers_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inspection_answers
    ADD CONSTRAINT inspection_answers_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: inspection_equipment inspection_equipment_equipment_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inspection_equipment
    ADD CONSTRAINT inspection_equipment_equipment_id_foreign FOREIGN KEY (equipment_id) REFERENCES public.equipment(id) ON DELETE RESTRICT;


--
-- Name: inspection_equipment inspection_equipment_inspection_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inspection_equipment
    ADD CONSTRAINT inspection_equipment_inspection_id_foreign FOREIGN KEY (inspection_id) REFERENCES public.inspections(id) ON DELETE CASCADE;


--
-- Name: inspections inspections_acknowledged_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inspections
    ADD CONSTRAINT inspections_acknowledged_by_foreign FOREIGN KEY (acknowledged_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: inspections inspections_area_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inspections
    ADD CONSTRAINT inspections_area_id_foreign FOREIGN KEY (area_id) REFERENCES public.areas(id) ON DELETE RESTRICT;


--
-- Name: inspections inspections_checklist_template_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inspections
    ADD CONSTRAINT inspections_checklist_template_id_foreign FOREIGN KEY (checklist_template_id) REFERENCES public.checklist_templates(id) ON DELETE RESTRICT;


--
-- Name: inspections inspections_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inspections
    ADD CONSTRAINT inspections_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: inspections inspections_inspector_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inspections
    ADD CONSTRAINT inspections_inspector_id_foreign FOREIGN KEY (inspector_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: inspections inspections_plant_area_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inspections
    ADD CONSTRAINT inspections_plant_area_id_foreign FOREIGN KEY (plant_area_id) REFERENCES public.plant_areas(id) ON DELETE SET NULL;


--
-- Name: inspections inspections_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inspections
    ADD CONSTRAINT inspections_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: instrument_types instrument_types_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instrument_types
    ADD CONSTRAINT instrument_types_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: instrument_types instrument_types_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instrument_types
    ADD CONSTRAINT instrument_types_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: manpower_plans manpower_plans_area_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.manpower_plans
    ADD CONSTRAINT manpower_plans_area_id_foreign FOREIGN KEY (area_id) REFERENCES public.areas(id) ON DELETE RESTRICT;


--
-- Name: manpower_plans manpower_plans_contract_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.manpower_plans
    ADD CONSTRAINT manpower_plans_contract_id_foreign FOREIGN KEY (contract_id) REFERENCES public.contracts(id) ON DELETE RESTRICT;


--
-- Name: manpower_plans manpower_plans_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.manpower_plans
    ADD CONSTRAINT manpower_plans_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: manpower_plans manpower_plans_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.manpower_plans
    ADD CONSTRAINT manpower_plans_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: mo_ptw mo_ptw_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mo_ptw
    ADD CONSTRAINT mo_ptw_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: mo_ptw mo_ptw_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mo_ptw
    ADD CONSTRAINT mo_ptw_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: model_has_permissions model_has_permissions_permission_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.model_has_permissions
    ADD CONSTRAINT model_has_permissions_permission_id_foreign FOREIGN KEY (permission_id) REFERENCES public.permissions(id) ON DELETE CASCADE;


--
-- Name: model_has_roles model_has_roles_role_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.model_has_roles
    ADD CONSTRAINT model_has_roles_role_id_foreign FOREIGN KEY (role_id) REFERENCES public.roles(id) ON DELETE CASCADE;


--
-- Name: plant_areas plant_areas_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.plant_areas
    ADD CONSTRAINT plant_areas_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: plant_areas plant_areas_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.plant_areas
    ADD CONSTRAINT plant_areas_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: positions positions_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.positions
    ADD CONSTRAINT positions_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: positions positions_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.positions
    ADD CONSTRAINT positions_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: ppe_categories ppe_categories_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_categories
    ADD CONSTRAINT ppe_categories_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: ppe_categories ppe_categories_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_categories
    ADD CONSTRAINT ppe_categories_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: ppe_check_types ppe_check_types_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_check_types
    ADD CONSTRAINT ppe_check_types_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: ppe_check_types ppe_check_types_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_check_types
    ADD CONSTRAINT ppe_check_types_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: ppe_criteria ppe_criteria_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_criteria
    ADD CONSTRAINT ppe_criteria_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: ppe_criteria ppe_criteria_ppe_check_type_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_criteria
    ADD CONSTRAINT ppe_criteria_ppe_check_type_id_foreign FOREIGN KEY (ppe_check_type_id) REFERENCES public.ppe_check_types(id) ON DELETE CASCADE;


--
-- Name: ppe_criteria ppe_criteria_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_criteria
    ADD CONSTRAINT ppe_criteria_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: ppe_inspection_results ppe_inspection_results_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_inspection_results
    ADD CONSTRAINT ppe_inspection_results_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: ppe_inspection_results ppe_inspection_results_ppe_check_type_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_inspection_results
    ADD CONSTRAINT ppe_inspection_results_ppe_check_type_id_foreign FOREIGN KEY (ppe_check_type_id) REFERENCES public.ppe_check_types(id) ON DELETE RESTRICT;


--
-- Name: ppe_inspection_results ppe_inspection_results_ppe_criterion_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_inspection_results
    ADD CONSTRAINT ppe_inspection_results_ppe_criterion_id_foreign FOREIGN KEY (ppe_criterion_id) REFERENCES public.ppe_criteria(id) ON DELETE RESTRICT;


--
-- Name: ppe_inspection_results ppe_inspection_results_ppe_inspection_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_inspection_results
    ADD CONSTRAINT ppe_inspection_results_ppe_inspection_id_foreign FOREIGN KEY (ppe_inspection_id) REFERENCES public.ppe_inspections(id) ON DELETE RESTRICT;


--
-- Name: ppe_inspection_results ppe_inspection_results_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_inspection_results
    ADD CONSTRAINT ppe_inspection_results_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: ppe_inspection_results ppe_inspection_results_worker_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_inspection_results
    ADD CONSTRAINT ppe_inspection_results_worker_id_foreign FOREIGN KEY (worker_id) REFERENCES public.workers(id) ON DELETE RESTRICT;


--
-- Name: ppe_inspection_workers ppe_inspection_workers_ppe_inspection_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_inspection_workers
    ADD CONSTRAINT ppe_inspection_workers_ppe_inspection_id_foreign FOREIGN KEY (ppe_inspection_id) REFERENCES public.ppe_inspections(id) ON DELETE RESTRICT;


--
-- Name: ppe_inspection_workers ppe_inspection_workers_worker_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_inspection_workers
    ADD CONSTRAINT ppe_inspection_workers_worker_id_foreign FOREIGN KEY (worker_id) REFERENCES public.workers(id) ON DELETE RESTRICT;


--
-- Name: ppe_inspections ppe_inspections_area_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_inspections
    ADD CONSTRAINT ppe_inspections_area_id_foreign FOREIGN KEY (area_id) REFERENCES public.areas(id) ON DELETE RESTRICT;


--
-- Name: ppe_inspections ppe_inspections_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_inspections
    ADD CONSTRAINT ppe_inspections_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: ppe_inspections ppe_inspections_inspector_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_inspections
    ADD CONSTRAINT ppe_inspections_inspector_id_foreign FOREIGN KEY (inspector_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: ppe_inspections ppe_inspections_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_inspections
    ADD CONSTRAINT ppe_inspections_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: ppe_issues ppe_issues_area_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_issues
    ADD CONSTRAINT ppe_issues_area_id_foreign FOREIGN KEY (area_id) REFERENCES public.areas(id) ON DELETE RESTRICT;


--
-- Name: ppe_issues ppe_issues_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_issues
    ADD CONSTRAINT ppe_issues_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: ppe_issues ppe_issues_ppe_item_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_issues
    ADD CONSTRAINT ppe_issues_ppe_item_id_foreign FOREIGN KEY (ppe_item_id) REFERENCES public.ppe_items(id) ON DELETE RESTRICT;


--
-- Name: ppe_issues ppe_issues_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_issues
    ADD CONSTRAINT ppe_issues_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: ppe_issues ppe_issues_worker_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_issues
    ADD CONSTRAINT ppe_issues_worker_id_foreign FOREIGN KEY (worker_id) REFERENCES public.workers(id) ON DELETE RESTRICT;


--
-- Name: ppe_items ppe_items_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_items
    ADD CONSTRAINT ppe_items_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: ppe_items ppe_items_ppe_category_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_items
    ADD CONSTRAINT ppe_items_ppe_category_id_foreign FOREIGN KEY (ppe_category_id) REFERENCES public.ppe_categories(id) ON DELETE RESTRICT;


--
-- Name: ppe_items ppe_items_ppe_check_type_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_items
    ADD CONSTRAINT ppe_items_ppe_check_type_id_foreign FOREIGN KEY (ppe_check_type_id) REFERENCES public.ppe_check_types(id) ON DELETE RESTRICT;


--
-- Name: ppe_items ppe_items_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_items
    ADD CONSTRAINT ppe_items_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: ppe_not_applicable ppe_not_applicable_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_not_applicable
    ADD CONSTRAINT ppe_not_applicable_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: ppe_not_applicable ppe_not_applicable_ppe_item_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_not_applicable
    ADD CONSTRAINT ppe_not_applicable_ppe_item_id_foreign FOREIGN KEY (ppe_item_id) REFERENCES public.ppe_items(id) ON DELETE RESTRICT;


--
-- Name: ppe_not_applicable ppe_not_applicable_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_not_applicable
    ADD CONSTRAINT ppe_not_applicable_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: ppe_not_applicable ppe_not_applicable_worker_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_not_applicable
    ADD CONSTRAINT ppe_not_applicable_worker_id_foreign FOREIGN KEY (worker_id) REFERENCES public.workers(id) ON DELETE RESTRICT;


--
-- Name: ppe_observation_items ppe_observation_items_observation_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_observation_items
    ADD CONSTRAINT ppe_observation_items_observation_id_foreign FOREIGN KEY (observation_id) REFERENCES public.ppe_observations(id) ON DELETE CASCADE;


--
-- Name: ppe_observations ppe_observations_area_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_observations
    ADD CONSTRAINT ppe_observations_area_id_foreign FOREIGN KEY (area_id) REFERENCES public.areas(id) ON DELETE RESTRICT;


--
-- Name: ppe_observations ppe_observations_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_observations
    ADD CONSTRAINT ppe_observations_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: ppe_observations ppe_observations_observer_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_observations
    ADD CONSTRAINT ppe_observations_observer_id_foreign FOREIGN KEY (observer_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: ppe_observations ppe_observations_plant_area_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_observations
    ADD CONSTRAINT ppe_observations_plant_area_id_foreign FOREIGN KEY (plant_area_id) REFERENCES public.plant_areas(id) ON DELETE SET NULL;


--
-- Name: ppe_observations ppe_observations_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_observations
    ADD CONSTRAINT ppe_observations_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: ppe_observations ppe_observations_worker_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_observations
    ADD CONSTRAINT ppe_observations_worker_id_foreign FOREIGN KEY (worker_id) REFERENCES public.workers(id) ON DELETE RESTRICT;


--
-- Name: ppe_receipts ppe_receipts_area_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_receipts
    ADD CONSTRAINT ppe_receipts_area_id_foreign FOREIGN KEY (area_id) REFERENCES public.areas(id) ON DELETE RESTRICT;


--
-- Name: ppe_receipts ppe_receipts_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_receipts
    ADD CONSTRAINT ppe_receipts_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: ppe_receipts ppe_receipts_ppe_item_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_receipts
    ADD CONSTRAINT ppe_receipts_ppe_item_id_foreign FOREIGN KEY (ppe_item_id) REFERENCES public.ppe_items(id) ON DELETE RESTRICT;


--
-- Name: ppe_receipts ppe_receipts_received_by_worker_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_receipts
    ADD CONSTRAINT ppe_receipts_received_by_worker_id_foreign FOREIGN KEY (received_by_worker_id) REFERENCES public.workers(id) ON DELETE SET NULL;


--
-- Name: ppe_receipts ppe_receipts_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ppe_receipts
    ADD CONSTRAINT ppe_receipts_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: role_has_permissions role_has_permissions_permission_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.role_has_permissions
    ADD CONSTRAINT role_has_permissions_permission_id_foreign FOREIGN KEY (permission_id) REFERENCES public.permissions(id) ON DELETE CASCADE;


--
-- Name: role_has_permissions role_has_permissions_role_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.role_has_permissions
    ADD CONSTRAINT role_has_permissions_role_id_foreign FOREIGN KEY (role_id) REFERENCES public.roles(id) ON DELETE CASCADE;


--
-- Name: safety_stats safety_stats_area_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.safety_stats
    ADD CONSTRAINT safety_stats_area_id_foreign FOREIGN KEY (area_id) REFERENCES public.areas(id) ON DELETE RESTRICT;


--
-- Name: safety_stats safety_stats_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.safety_stats
    ADD CONSTRAINT safety_stats_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: safety_stats safety_stats_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.safety_stats
    ADD CONSTRAINT safety_stats_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: sap_entries sap_entries_area_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sap_entries
    ADD CONSTRAINT sap_entries_area_id_foreign FOREIGN KEY (area_id) REFERENCES public.areas(id) ON DELETE RESTRICT;


--
-- Name: sap_entries sap_entries_contract_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sap_entries
    ADD CONSTRAINT sap_entries_contract_id_foreign FOREIGN KEY (contract_id) REFERENCES public.contracts(id) ON DELETE RESTRICT;


--
-- Name: sap_entries sap_entries_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sap_entries
    ADD CONSTRAINT sap_entries_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: sap_entries sap_entries_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sap_entries
    ADD CONSTRAINT sap_entries_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: sap_entries sap_entries_worker_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sap_entries
    ADD CONSTRAINT sap_entries_worker_id_foreign FOREIGN KEY (worker_id) REFERENCES public.workers(id) ON DELETE RESTRICT;


--
-- Name: shared_equipment shared_equipment_area_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shared_equipment
    ADD CONSTRAINT shared_equipment_area_id_foreign FOREIGN KEY (area_id) REFERENCES public.areas(id) ON DELETE RESTRICT;


--
-- Name: shared_equipment_categories shared_equipment_categories_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shared_equipment_categories
    ADD CONSTRAINT shared_equipment_categories_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: shared_equipment_categories shared_equipment_categories_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shared_equipment_categories
    ADD CONSTRAINT shared_equipment_categories_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: shared_equipment shared_equipment_category_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shared_equipment
    ADD CONSTRAINT shared_equipment_category_id_foreign FOREIGN KEY (category_id) REFERENCES public.shared_equipment_categories(id) ON DELETE RESTRICT;


--
-- Name: shared_equipment_checks shared_equipment_checks_area_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shared_equipment_checks
    ADD CONSTRAINT shared_equipment_checks_area_id_foreign FOREIGN KEY (area_id) REFERENCES public.areas(id) ON DELETE RESTRICT;


--
-- Name: shared_equipment_checks shared_equipment_checks_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shared_equipment_checks
    ADD CONSTRAINT shared_equipment_checks_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: shared_equipment_checks shared_equipment_checks_shared_equipment_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shared_equipment_checks
    ADD CONSTRAINT shared_equipment_checks_shared_equipment_id_foreign FOREIGN KEY (shared_equipment_id) REFERENCES public.shared_equipment(id) ON DELETE CASCADE;


--
-- Name: shared_equipment_checks shared_equipment_checks_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shared_equipment_checks
    ADD CONSTRAINT shared_equipment_checks_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: shared_equipment shared_equipment_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shared_equipment
    ADD CONSTRAINT shared_equipment_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: shared_equipment_submissions shared_equipment_submissions_area_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shared_equipment_submissions
    ADD CONSTRAINT shared_equipment_submissions_area_id_foreign FOREIGN KEY (area_id) REFERENCES public.areas(id) ON DELETE RESTRICT;


--
-- Name: shared_equipment_submissions shared_equipment_submissions_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shared_equipment_submissions
    ADD CONSTRAINT shared_equipment_submissions_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: shared_equipment_submissions shared_equipment_submissions_submitted_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shared_equipment_submissions
    ADD CONSTRAINT shared_equipment_submissions_submitted_by_foreign FOREIGN KEY (submitted_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: shared_equipment_submissions shared_equipment_submissions_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shared_equipment_submissions
    ADD CONSTRAINT shared_equipment_submissions_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: shared_equipment shared_equipment_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shared_equipment
    ADD CONSTRAINT shared_equipment_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: tbm_attendees tbm_attendees_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tbm_attendees
    ADD CONSTRAINT tbm_attendees_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: tbm_attendees tbm_attendees_tbm_session_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tbm_attendees
    ADD CONSTRAINT tbm_attendees_tbm_session_id_foreign FOREIGN KEY (tbm_session_id) REFERENCES public.tbm_sessions(id) ON DELETE CASCADE;


--
-- Name: tbm_attendees tbm_attendees_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tbm_attendees
    ADD CONSTRAINT tbm_attendees_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: tbm_attendees tbm_attendees_worker_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tbm_attendees
    ADD CONSTRAINT tbm_attendees_worker_id_foreign FOREIGN KEY (worker_id) REFERENCES public.workers(id) ON DELETE RESTRICT;


--
-- Name: tbm_sessions tbm_sessions_area_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tbm_sessions
    ADD CONSTRAINT tbm_sessions_area_id_foreign FOREIGN KEY (area_id) REFERENCES public.areas(id) ON DELETE RESTRICT;


--
-- Name: tbm_sessions tbm_sessions_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tbm_sessions
    ADD CONSTRAINT tbm_sessions_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: tbm_sessions tbm_sessions_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tbm_sessions
    ADD CONSTRAINT tbm_sessions_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: tech_activities tech_activities_activity_category_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tech_activities
    ADD CONSTRAINT tech_activities_activity_category_id_foreign FOREIGN KEY (activity_category_id) REFERENCES public.activity_categories(id) ON DELETE RESTRICT;


--
-- Name: tech_activities tech_activities_area_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tech_activities
    ADD CONSTRAINT tech_activities_area_id_foreign FOREIGN KEY (area_id) REFERENCES public.areas(id) ON DELETE RESTRICT;


--
-- Name: tech_activities tech_activities_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tech_activities
    ADD CONSTRAINT tech_activities_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: tech_activities tech_activities_inspection_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tech_activities
    ADD CONSTRAINT tech_activities_inspection_id_foreign FOREIGN KEY (inspection_id) REFERENCES public.inspections(id) ON DELETE SET NULL;


--
-- Name: tech_activities tech_activities_plant_area_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tech_activities
    ADD CONSTRAINT tech_activities_plant_area_id_foreign FOREIGN KEY (plant_area_id) REFERENCES public.plant_areas(id) ON DELETE RESTRICT;


--
-- Name: tech_activities tech_activities_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tech_activities
    ADD CONSTRAINT tech_activities_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: tech_activity_crew tech_activity_crew_tech_activity_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tech_activity_crew
    ADD CONSTRAINT tech_activity_crew_tech_activity_id_foreign FOREIGN KEY (tech_activity_id) REFERENCES public.tech_activities(id) ON DELETE CASCADE;


--
-- Name: tech_activity_crew tech_activity_crew_worker_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tech_activity_crew
    ADD CONSTRAINT tech_activity_crew_worker_id_foreign FOREIGN KEY (worker_id) REFERENCES public.workers(id) ON DELETE RESTRICT;


--
-- Name: tech_activity_equipment tech_activity_equipment_equipment_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tech_activity_equipment
    ADD CONSTRAINT tech_activity_equipment_equipment_id_foreign FOREIGN KEY (equipment_id) REFERENCES public.equipment(id) ON DELETE RESTRICT;


--
-- Name: tech_activity_equipment tech_activity_equipment_tech_activity_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tech_activity_equipment
    ADD CONSTRAINT tech_activity_equipment_tech_activity_id_foreign FOREIGN KEY (tech_activity_id) REFERENCES public.tech_activities(id) ON DELETE CASCADE;


--
-- Name: tech_doc_files tech_doc_files_area_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tech_doc_files
    ADD CONSTRAINT tech_doc_files_area_id_foreign FOREIGN KEY (area_id) REFERENCES public.areas(id) ON DELETE RESTRICT;


--
-- Name: tech_doc_files tech_doc_files_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tech_doc_files
    ADD CONSTRAINT tech_doc_files_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: tech_doc_files tech_doc_files_folder_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tech_doc_files
    ADD CONSTRAINT tech_doc_files_folder_id_foreign FOREIGN KEY (folder_id) REFERENCES public.tech_doc_folders(id) ON DELETE RESTRICT;


--
-- Name: tech_doc_files tech_doc_files_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tech_doc_files
    ADD CONSTRAINT tech_doc_files_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: tech_doc_folders tech_doc_folders_area_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tech_doc_folders
    ADD CONSTRAINT tech_doc_folders_area_id_foreign FOREIGN KEY (area_id) REFERENCES public.areas(id) ON DELETE RESTRICT;


--
-- Name: tech_doc_folders tech_doc_folders_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tech_doc_folders
    ADD CONSTRAINT tech_doc_folders_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: tech_doc_folders tech_doc_folders_parent_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tech_doc_folders
    ADD CONSTRAINT tech_doc_folders_parent_id_foreign FOREIGN KEY (parent_id) REFERENCES public.tech_doc_folders(id) ON DELETE RESTRICT;


--
-- Name: tech_doc_folders tech_doc_folders_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tech_doc_folders
    ADD CONSTRAINT tech_doc_folders_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: tool_categories tool_categories_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tool_categories
    ADD CONSTRAINT tool_categories_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: tool_categories tool_categories_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tool_categories
    ADD CONSTRAINT tool_categories_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: tool_inspection_rows tool_inspection_rows_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tool_inspection_rows
    ADD CONSTRAINT tool_inspection_rows_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: tool_inspection_rows tool_inspection_rows_tool_inspection_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tool_inspection_rows
    ADD CONSTRAINT tool_inspection_rows_tool_inspection_id_foreign FOREIGN KEY (tool_inspection_id) REFERENCES public.tool_inspections(id) ON DELETE CASCADE;


--
-- Name: tool_inspection_rows tool_inspection_rows_tool_template_item_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tool_inspection_rows
    ADD CONSTRAINT tool_inspection_rows_tool_template_item_id_foreign FOREIGN KEY (tool_template_item_id) REFERENCES public.tool_template_items(id) ON DELETE SET NULL;


--
-- Name: tool_inspection_rows tool_inspection_rows_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tool_inspection_rows
    ADD CONSTRAINT tool_inspection_rows_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: tool_inspections tool_inspections_area_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tool_inspections
    ADD CONSTRAINT tool_inspections_area_id_foreign FOREIGN KEY (area_id) REFERENCES public.areas(id) ON DELETE RESTRICT;


--
-- Name: tool_inspections tool_inspections_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tool_inspections
    ADD CONSTRAINT tool_inspections_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: tool_inspections tool_inspections_inspected_by_worker_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tool_inspections
    ADD CONSTRAINT tool_inspections_inspected_by_worker_id_foreign FOREIGN KEY (inspected_by_worker_id) REFERENCES public.workers(id) ON DELETE RESTRICT;


--
-- Name: tool_inspections tool_inspections_submitted_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tool_inspections
    ADD CONSTRAINT tool_inspections_submitted_by_foreign FOREIGN KEY (submitted_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: tool_inspections tool_inspections_tool_template_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tool_inspections
    ADD CONSTRAINT tool_inspections_tool_template_id_foreign FOREIGN KEY (tool_template_id) REFERENCES public.tool_templates(id) ON DELETE RESTRICT;


--
-- Name: tool_inspections tool_inspections_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tool_inspections
    ADD CONSTRAINT tool_inspections_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: tool_inspections tool_inspections_worker_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tool_inspections
    ADD CONSTRAINT tool_inspections_worker_id_foreign FOREIGN KEY (worker_id) REFERENCES public.workers(id) ON DELETE RESTRICT;


--
-- Name: tool_issues tool_issues_area_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tool_issues
    ADD CONSTRAINT tool_issues_area_id_foreign FOREIGN KEY (area_id) REFERENCES public.areas(id) ON DELETE RESTRICT;


--
-- Name: tool_issues tool_issues_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tool_issues
    ADD CONSTRAINT tool_issues_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: tool_issues tool_issues_tool_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tool_issues
    ADD CONSTRAINT tool_issues_tool_id_foreign FOREIGN KEY (tool_id) REFERENCES public.tools(id) ON DELETE RESTRICT;


--
-- Name: tool_issues tool_issues_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tool_issues
    ADD CONSTRAINT tool_issues_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: tool_issues tool_issues_worker_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tool_issues
    ADD CONSTRAINT tool_issues_worker_id_foreign FOREIGN KEY (worker_id) REFERENCES public.workers(id) ON DELETE RESTRICT;


--
-- Name: tool_receipts tool_receipts_area_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tool_receipts
    ADD CONSTRAINT tool_receipts_area_id_foreign FOREIGN KEY (area_id) REFERENCES public.areas(id) ON DELETE RESTRICT;


--
-- Name: tool_receipts tool_receipts_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tool_receipts
    ADD CONSTRAINT tool_receipts_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: tool_receipts tool_receipts_received_by_worker_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tool_receipts
    ADD CONSTRAINT tool_receipts_received_by_worker_id_foreign FOREIGN KEY (received_by_worker_id) REFERENCES public.workers(id) ON DELETE SET NULL;


--
-- Name: tool_receipts tool_receipts_tool_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tool_receipts
    ADD CONSTRAINT tool_receipts_tool_id_foreign FOREIGN KEY (tool_id) REFERENCES public.tools(id) ON DELETE RESTRICT;


--
-- Name: tool_receipts tool_receipts_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tool_receipts
    ADD CONSTRAINT tool_receipts_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: tool_template_items tool_template_items_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tool_template_items
    ADD CONSTRAINT tool_template_items_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: tool_template_items tool_template_items_tool_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tool_template_items
    ADD CONSTRAINT tool_template_items_tool_id_foreign FOREIGN KEY (tool_id) REFERENCES public.tools(id) ON DELETE SET NULL;


--
-- Name: tool_template_items tool_template_items_tool_template_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tool_template_items
    ADD CONSTRAINT tool_template_items_tool_template_id_foreign FOREIGN KEY (tool_template_id) REFERENCES public.tool_templates(id) ON DELETE CASCADE;


--
-- Name: tool_template_items tool_template_items_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tool_template_items
    ADD CONSTRAINT tool_template_items_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: tool_templates tool_templates_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tool_templates
    ADD CONSTRAINT tool_templates_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: tool_templates tool_templates_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tool_templates
    ADD CONSTRAINT tool_templates_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: tools tools_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tools
    ADD CONSTRAINT tools_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: tools tools_tool_category_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tools
    ADD CONSTRAINT tools_tool_category_id_foreign FOREIGN KEY (tool_category_id) REFERENCES public.tool_categories(id) ON DELETE RESTRICT;


--
-- Name: tools tools_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tools
    ADD CONSTRAINT tools_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: training_records training_records_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.training_records
    ADD CONSTRAINT training_records_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: training_records training_records_training_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.training_records
    ADD CONSTRAINT training_records_training_id_foreign FOREIGN KEY (training_id) REFERENCES public.trainings(id) ON DELETE RESTRICT;


--
-- Name: training_records training_records_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.training_records
    ADD CONSTRAINT training_records_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: training_records training_records_worker_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.training_records
    ADD CONSTRAINT training_records_worker_id_foreign FOREIGN KEY (worker_id) REFERENCES public.workers(id) ON DELETE RESTRICT;


--
-- Name: training_requirements training_requirements_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.training_requirements
    ADD CONSTRAINT training_requirements_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: training_requirements training_requirements_position_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.training_requirements
    ADD CONSTRAINT training_requirements_position_id_foreign FOREIGN KEY (position_id) REFERENCES public.positions(id) ON DELETE RESTRICT;


--
-- Name: training_requirements training_requirements_training_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.training_requirements
    ADD CONSTRAINT training_requirements_training_id_foreign FOREIGN KEY (training_id) REFERENCES public.trainings(id) ON DELETE RESTRICT;


--
-- Name: training_requirements training_requirements_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.training_requirements
    ADD CONSTRAINT training_requirements_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: training_requirements training_requirements_worker_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.training_requirements
    ADD CONSTRAINT training_requirements_worker_id_foreign FOREIGN KEY (worker_id) REFERENCES public.workers(id) ON DELETE RESTRICT;


--
-- Name: trainings trainings_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trainings
    ADD CONSTRAINT trainings_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: trainings trainings_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trainings
    ADD CONSTRAINT trainings_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: user_areas user_areas_area_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_areas
    ADD CONSTRAINT user_areas_area_id_foreign FOREIGN KEY (area_id) REFERENCES public.areas(id) ON DELETE CASCADE;


--
-- Name: user_areas user_areas_user_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_areas
    ADD CONSTRAINT user_areas_user_id_foreign FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: users users_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: users users_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: workers workers_area_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workers
    ADD CONSTRAINT workers_area_id_foreign FOREIGN KEY (area_id) REFERENCES public.areas(id) ON DELETE RESTRICT;


--
-- Name: workers workers_created_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workers
    ADD CONSTRAINT workers_created_by_foreign FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: workers workers_position_id_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workers
    ADD CONSTRAINT workers_position_id_foreign FOREIGN KEY (position_id) REFERENCES public.positions(id) ON DELETE RESTRICT;


--
-- Name: workers workers_updated_by_foreign; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workers
    ADD CONSTRAINT workers_updated_by_foreign FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- PostgreSQL database dump complete
--

\unrestrict kwlfncmsyyBtNcOnjbNbK0B5L8B0BNa57eX3hE8bgQN6iX54SJM1vRPVnM8DqoK

