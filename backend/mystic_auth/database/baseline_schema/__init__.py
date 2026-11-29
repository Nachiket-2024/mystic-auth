"""What the baseline migration builds, split into small modules.

Frozen once a database has run the baseline: Alembic never reruns it, so a later
change here would reach new databases only. Add a new migration instead.
"""
