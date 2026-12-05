-- Synthetic demonstration roster ONLY. Run after initial migration in staging.
-- No actual names, phone numbers, email addresses or compensation information.
WITH groups(department,role,qty,ord) AS (VALUES
 ('Ownership','Owner',2,1),('Office/CAD','Office',1,2),('Sales','Employee',3,3),
 ('Head Installers','Crew Lead',2,4),('Installers','Employee',10,5),('Helpers','Employee',8,6),
 ('Shop','Employee',2,7),('Concrete','Employee',2,8),('Warranty/Service','Employee',1,9)
), expanded AS (
 SELECT department,role,ord,n, row_number() OVER(ORDER BY ord,n) AS seq
 FROM groups CROSS JOIN LATERAL generate_series(1,qty) AS n
)
INSERT INTO employees(id,display_name,department,role,language,hired_on)
SELECT 'MS-'||lpad(seq::text,3,'0'),'Demo '||department||' '||lpad(n::text,2,'0'),department,role,
 CASE WHEN seq%5=0 THEN 'es' ELSE 'en' END, date '2025-01-01' FROM expanded
ON CONFLICT(id) DO NOTHING;
INSERT INTO crews(label,lead_id) VALUES('Demo Crew A','MS-007'),('Demo Crew B','MS-008') ON CONFLICT(label) DO NOTHING;
INSERT INTO crew_assignments(employee_id,crew_id,starts_on)
SELECT e.id,c.id,date '2025-01-01' FROM employees e JOIN crews c ON c.label =
 CASE WHEN e.id BETWEEN 'MS-009' AND 'MS-013' OR e.id BETWEEN 'MS-019' AND 'MS-022' THEN 'Demo Crew A' ELSE 'Demo Crew B' END
WHERE e.department IN ('Installers','Helpers') AND NOT EXISTS(SELECT 1 FROM crew_assignments a WHERE a.employee_id=e.id);
INSERT INTO pto_accounts(employee_id,allowance_units,balance_units)
SELECT id,10,0 FROM employees ON CONFLICT(employee_id) DO NOTHING;
-- Initial credits are ledger entries; not a real company accrual policy.
WITH credited AS (
 INSERT INTO pto_ledger(employee_id,action,delta_units,actor_id,reason)
 SELECT employee_id,'Credit',10,'MS-001','Fictional staging opening balance' FROM pto_accounts p
 WHERE NOT EXISTS(SELECT 1 FROM pto_ledger l WHERE l.employee_id=p.employee_id)
 RETURNING employee_id,delta_units
)
UPDATE pto_accounts p SET balance_units=p.balance_units+c.delta_units FROM credited c WHERE p.employee_id=c.employee_id;
