-- phase: expand
-- Changes no table. From here on a deletion that has begun is kept with what it takes to go on (`begun` in the request's
-- row of auth.verification, apps/api/src/libs/auth/deletion-requests.ts). An API from before this migration lets any
-- fresh sign-in finish one, so it must not run on a database that has had it: `unset.sh/schema` in
-- deploy/services/unset/kubernetes.yaml names it, and deploy.sh goes back to no commit without it.
SELECT 1;
