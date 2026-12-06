-- Data only: every requisition in a bundle now shares one attachment group, so an invoice
-- attached to one item shows on all of them. Merge the groups of bundles made before this.

-- Every group used by a bundle's requisitions or by the queue lines pushed from them.
CREATE TEMP TABLE bundle_groups AS
SELECT r.workspace_id, r.bundle_id, r.attachment_group_id AS g, r.created_at
FROM requisitions r
WHERE r.bundle_id IS NOT NULL AND r.attachment_group_id IS NOT NULL
UNION ALL
SELECT r.workspace_id, r.bundle_id, q.attachment_group_id AS g, q.created_at
FROM queue_items q
JOIN requisitions r ON r.id = q.requisition_id
WHERE r.bundle_id IS NOT NULL AND q.attachment_group_id IS NOT NULL;

-- A group seen in more than one bundle is left alone.
DELETE FROM bundle_groups
WHERE g IN (SELECT g FROM bundle_groups GROUP BY g HAVING COUNT(DISTINCT workspace_id || ':' || bundle_id) > 1);

-- The bundle's group: its earliest one.
CREATE TEMP TABLE bundle_canon AS
SELECT DISTINCT ON (workspace_id, bundle_id) workspace_id, bundle_id, g AS canonical
FROM bundle_groups
ORDER BY workspace_id, bundle_id, created_at, g;

-- Move the files from the other groups into it.
UPDATE queue_item_attachments a
SET attachment_group_id = c.canonical
FROM bundle_groups b
JOIN bundle_canon c ON c.workspace_id = b.workspace_id AND c.bundle_id = b.bundle_id
WHERE a.workspace_id = b.workspace_id AND a.attachment_group_id = b.g AND b.g <> c.canonical;

-- Point every requisition of the bundle, and its queue line, at it.
UPDATE requisitions r
SET attachment_group_id = c.canonical
FROM bundle_canon c
WHERE r.workspace_id = c.workspace_id AND r.bundle_id = c.bundle_id
  AND r.attachment_group_id IS DISTINCT FROM c.canonical;

UPDATE queue_items q
SET attachment_group_id = r.attachment_group_id
FROM requisitions r
JOIN bundle_canon c ON c.workspace_id = r.workspace_id AND c.bundle_id = r.bundle_id
WHERE q.requisition_id = r.id AND q.attachment_group_id IS DISTINCT FROM r.attachment_group_id;

-- The old app copied a bundle's shared files into each item's own group; drop those
-- duplicates (same name and size in the merged group), keeping the earliest row.
DELETE FROM queue_item_attachments a
USING queue_item_attachments b
WHERE a.attachment_group_id IN (SELECT canonical FROM bundle_canon)
  AND a.attachment_group_id = b.attachment_group_id
  AND a.file_name = b.file_name
  AND a.size_bytes IS NOT NULL AND a.size_bytes = b.size_bytes
  AND (a.created_at, a.id) > (b.created_at, b.id);

DROP TABLE bundle_canon;
DROP TABLE bundle_groups;
