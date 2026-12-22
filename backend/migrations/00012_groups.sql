-- +goose Up
-- Groups of users, which folders and connections grant access to. Everyone is
-- built in: every user is in it, without being stored as a member, so new
-- users are in it without a write.
CREATE TABLE groups (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name       text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
    everyone   boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX groups_name_idx ON groups (lower(name));
CREATE UNIQUE INDEX groups_everyone_idx ON groups (everyone) WHERE everyone;

INSERT INTO groups (name, everyone) VALUES ('Everyone', true);

CREATE TABLE group_members (
    group_id uuid NOT NULL REFERENCES groups (id) ON DELETE CASCADE,
    user_id  uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    PRIMARY KEY (group_id, user_id)
);

CREATE INDEX group_members_user_id_idx ON group_members (user_id);

-- The groups someone joins when they accept an invitation.
CREATE TABLE invitation_groups (
    invitation_id uuid NOT NULL REFERENCES invitations (id) ON DELETE CASCADE,
    group_id      uuid NOT NULL REFERENCES groups (id) ON DELETE CASCADE,
    PRIMARY KEY (invitation_id, group_id)
);

-- +goose Down
DROP TABLE invitation_groups;
DROP TABLE group_members;
DROP TABLE groups;
