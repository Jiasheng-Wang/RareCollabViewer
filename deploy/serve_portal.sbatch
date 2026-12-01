#!/bin/bash -l
#SBATCH --job-name=rcviewer
#SBATCH --partition=debugq
#SBATCH --nodelist=droidnode002
#SBATCH --time=06:10:00
#SBATCH --cpus-per-task=2
#SBATCH --mem=4G
#SBATCH --output=/dev/null
#
# Keeps the portal running on droidnode002. Each job serves for ~6 hours; when it ends normally it
# queues the next job. If the server stops within MIN_UPTIME_MINUTES (e.g. a setup error), nothing
# is queued, so a failure never turns into an endless chain of jobs.
#   Start:  sbatch serve_portal.sbatch     (from any folder; everything is logged to $LOG)
#   Stop:   scancel -n rcviewer            (stops the running job; nothing new is queued)
#   Status: squeue -n rcviewer ; tail -n 20 $LOG

# ---- Settings ----
CONDA_ENV=jwconda
DB=/home/jiashengw/RareCollabViewerDev/test/portal.db
OUT=/home/jiashengw/RareCollabViewerDev/test/json_output
DEPENDENCE=/home/jiashengw/RareCollabViewerDev/dependence     # gnomAD for the variant page (gnomad/ inside)
PORT=12221
LOG=/home/jiashengw/RareCollabViewerDev/server/rcviewer.log    # one file, appended by every run
RUN_MINUTES=355           # stop a little before the time limit so the server shuts down cleanly
MIN_UPTIME_MINUTES=10     # a shorter run counts as a failure: no next job is queued

mkdir -p "$(dirname "$LOG")"
exec >> "$LOG" 2>&1
echo "=== $(date '+%F %T') job $SLURM_JOB_ID on $(hostname)"

# ---- Never run two servers ----
OTHERS=$(squeue -h -u "$USER" -n "$SLURM_JOB_NAME" -t RUNNING -o %i | grep -vx "$SLURM_JOB_ID")
if [ -n "$OTHERS" ]; then
    echo "Another rcviewer job is already running ($OTHERS); exiting."
    exit 1
fi

# ---- Environment: batch jobs do not load conda's shell setup, so load it explicitly ----
if ! { eval "$(conda shell.bash hook)" && conda activate "$CONDA_ENV"; }; then
    echo "conda activate $CONDA_ENV failed; not queuing another run."
    exit 1
fi

# ---- Serve ----
START=$(date +%s)
timeout --signal=INT "${RUN_MINUTES}m" rcviewer serve --db "$DB" --out "$OUT" --dependence "$DEPENDENCE" --port "$PORT"
STATUS=$?
UPTIME_S=$(( $(date +%s) - START ))
echo "$(date '+%F %T') server stopped after $(( UPTIME_S / 60 )) min (exit $STATUS)"

# ---- Queue the next run, only after a healthy run ----
if [ "$UPTIME_S" -ge $(( MIN_UPTIME_MINUTES * 60 )) ]; then
    SELF=$(scontrol show job "$SLURM_JOB_ID" | sed -n 's/^ *Command=//p')
    sbatch --dependency=afterany:"$SLURM_JOB_ID" "$SELF"
else
    echo "Stopped within $MIN_UPTIME_MINUTES min, so no next run is queued. Fix the error above, then sbatch again."
fi
