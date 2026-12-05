ALTER TABLE confirmations ADD COLUMN client_request_id uuid NOT NULL;
CREATE UNIQUE INDEX confirm_request_id ON confirmations(employee_id,client_request_id);
