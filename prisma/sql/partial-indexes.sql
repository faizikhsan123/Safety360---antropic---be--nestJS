-- Partial / expression unique indexes of the Laravel schema (source of truth: Laravel migrations).
-- Prisma cannot model these fully; they are preserved by never letting Prisma manage migrations.
-- Generated from pg_dump of safety360_test. Verify with: npm run db:check-indexes
CREATE UNIQUE INDEX checklist_templates_one_draft ON public.checklist_templates USING btree (area_id) WHERE (((status)::text = 'Draft'::text) AND (deleted_at IS NULL));
CREATE UNIQUE INDEX checklist_templates_one_published ON public.checklist_templates USING btree (area_id) WHERE (((status)::text = 'Published'::text) AND (deleted_at IS NULL));
CREATE UNIQUE INDEX manpower_plans_contract_period_unique ON public.manpower_plans USING btree (contract_id, period) WHERE (deleted_at IS NULL);
CREATE UNIQUE INDEX sap_entries_contract_period_worker_unique ON public.sap_entries USING btree (contract_id, period, worker_id) WHERE (deleted_at IS NULL);
CREATE UNIQUE INDEX shared_equipment_area_code_unique ON public.shared_equipment USING btree (area_id, lower((code)::text)) WHERE (deleted_at IS NULL);
CREATE UNIQUE INDEX shared_equipment_categories_name_unique ON public.shared_equipment_categories USING btree (lower((name)::text)) WHERE (deleted_at IS NULL);
CREATE UNIQUE INDEX shared_equipment_checks_item_period_unique ON public.shared_equipment_checks USING btree (shared_equipment_id, period) WHERE (deleted_at IS NULL);
CREATE UNIQUE INDEX shared_equipment_submissions_area_period_unique ON public.shared_equipment_submissions USING btree (area_id, period) WHERE (deleted_at IS NULL);
CREATE UNIQUE INDEX tech_doc_files_name_unique ON public.tech_doc_files USING btree (area_id, COALESCE(folder_id, (0)::bigint), lower((name)::text)) WHERE (deleted_at IS NULL);
CREATE UNIQUE INDEX tech_doc_folders_name_unique ON public.tech_doc_folders USING btree (area_id, COALESCE(parent_id, (0)::bigint), lower((name)::text)) WHERE (deleted_at IS NULL);
CREATE UNIQUE INDEX tool_categories_name_unique ON public.tool_categories USING btree (lower((name)::text)) WHERE (deleted_at IS NULL);
CREATE UNIQUE INDEX tool_inspections_worker_period_unique ON public.tool_inspections USING btree (worker_id, period) WHERE (deleted_at IS NULL);
CREATE UNIQUE INDEX tool_templates_name_unique ON public.tool_templates USING btree (lower((name)::text)) WHERE (deleted_at IS NULL);
CREATE UNIQUE INDEX tools_code_unique ON public.tools USING btree (lower((code)::text)) WHERE ((deleted_at IS NULL) AND (code IS NOT NULL));
CREATE UNIQUE INDEX tools_name_unique ON public.tools USING btree (lower((name)::text)) WHERE (deleted_at IS NULL);
CREATE UNIQUE INDEX training_requirements_position_unique ON public.training_requirements USING btree (position_id, training_id) WHERE ((position_id IS NOT NULL) AND (deleted_at IS NULL));
CREATE UNIQUE INDEX training_requirements_worker_unique ON public.training_requirements USING btree (worker_id, training_id) WHERE ((worker_id IS NOT NULL) AND (deleted_at IS NULL));
CREATE UNIQUE INDEX trainings_code_unique ON public.trainings USING btree (lower((code)::text)) WHERE ((deleted_at IS NULL) AND (code IS NOT NULL));
CREATE UNIQUE INDEX users_email_lower_unique ON public.users USING btree (lower((email)::text)) WHERE (deleted_at IS NULL);
