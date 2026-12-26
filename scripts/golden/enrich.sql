-- Golden diff: the Laravel demo seeders only produce whole numbers, so decimal columns would never show a typing or rounding
-- difference. Applied by setup-db.ts to the THROWAWAY safety360_golden_laravel before it is cloned (idempotent).
UPDATE tech_activities SET duration_hours = (ARRAY[1.5, 0.5, 2.5, 12.5, 3.0])[1 + (id % 5)];
UPDATE safety_stats SET man_hours = (ARRAY[1225.50, 631.25, 0.00, 99.99])[1 + (id % 4)];
