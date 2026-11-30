"use client";

import { useEffect, useState } from "react";
import {
  Alert,
  Box,
  Button,
  Card,
  Chip,
  Dialog,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  MenuItem,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from "@mui/material";
import { api } from "@/lib/api";
import { Eyebrow, PageSkeleton, useData } from "@/components/Frame";

type Policy = { enforceActivation: boolean; minAndroidBuild: number; updateUrl: string; maxNewInstallsPerIpHour: number };
type Release = {
  id: string;
  releaseIdentity: string;
  versionName: string;
  buildNumber: number;
  platform: string;
  releaseChannel: string;
  keyVersion: string;
  status: "draft" | "active" | "deprecated" | "revoked" | "archived";
  activationCount: number;
  installations: number;
  activeInstallations: number;
  createdAt: string;
  lastActivationAt: string | null;
  belowMinimum: boolean;
};
type Detail = {
  release: Release & { notes?: string; activatedAt?: string; revokedAt?: string };
  installations: Array<{ id: string; userId: string; deviceLabel: string; activationCount: number; lastSeenAt: string; createdAt: string; revokedAt: string | null; revokedReason: string }>;
  history: Array<{ id: string; actorId: string; action: string; meta: Record<string, unknown>; createdAt: string }>;
};

const STATUS_COLOR: Record<Release["status"], "default" | "success" | "warning" | "error"> = {
  draft: "default",
  active: "success",
  deprecated: "warning",
  revoked: "error",
  archived: "default",
};

const when = (value?: string | null) => (value ? new Date(value).toLocaleString() : "—");

export default function ReleasesPage() {
  const list = useData<{ policy: Policy; releases: Release[] }>("/admin/releases");
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [openId, setOpenId] = useState("");
  const [detail, setDetail] = useState<Detail | null>(null);

  useEffect(() => {
    if (list.data?.policy) setPolicy(list.data.policy);
  }, [list.data?.policy]);

  async function run(key: string, action: () => Promise<unknown>, done: string) {
    setBusy(key);
    setError("");
    setMessage("");
    try {
      await action();
      setMessage(done);
      list.reload();
      if (openId) setDetail(await api<Detail>(`/admin/releases/${openId}`));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Action failed");
    } finally {
      setBusy("");
    }
  }

  function setStatus(release: Release, status: Release["status"]) {
    if (status === "revoked" && !window.confirm(`Revoke ${release.releaseIdentity} (build ${release.buildNumber})? Apps on this build will be asked to update.`)) return;
    return run(
      `${release.id}:${status}`,
      () => api(`/admin/releases/${release.id}/status`, { method: "POST", body: JSON.stringify({ status }) }),
      `${release.releaseIdentity} is now ${status}`,
    );
  }

  async function openDetail(id: string) {
    setOpenId(id);
    setDetail(null);
    try {
      setDetail(await api<Detail>(`/admin/releases/${id}`));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load release");
    }
  }

  const releases = list.data?.releases || [];

  return (
    <Box>
      <Eyebrow>MOBILE APP</Eyebrow>
      <Typography variant="h1">App releases</Typography>
      <Typography color="text.secondary" sx={{ mb: 2 }}>
        Every Android build carries its own encrypted release token. Activate, deprecate or revoke builds here, and set the oldest build
        that may still be used. The master key never leaves the server.
      </Typography>
      {(list.error || error) && <Alert severity="error" sx={{ mb: 2 }}>{list.error || error}</Alert>}
      {message && <Alert severity="success" sx={{ mb: 2 }}>{message}</Alert>}
      {list.loading && !list.data ? <PageSkeleton rows={4} /> : null}

      {policy && (
        <Card sx={{ p: 2, mb: 2 }}>
          <Typography fontWeight={700} sx={{ mb: 1 }}>Update policy</Typography>
          <FormControlLabel
            control={<Switch checked={policy.enforceActivation} onChange={(event) => setPolicy({ ...policy, enforceActivation: event.target.checked })} />}
            label="Require app activation (older builds without a release token are asked to update)"
          />
          {policy.enforceActivation && !list.data?.policy.enforceActivation ? (
            <Alert severity="warning" sx={{ my: 1 }}>
              Turn this on only after pilot students have installed a build with a release token. Older APKs will show the update screen.
            </Alert>
          ) : null}
          <Box sx={{ display: "flex", gap: 2, flexWrap: "wrap", mt: 1 }}>
            <TextField
              label="Minimum Android build"
              type="number"
              size="small"
              value={policy.minAndroidBuild}
              onChange={(event) => setPolicy({ ...policy, minAndroidBuild: Math.max(0, Number(event.target.value) || 0) })}
              helperText="Builds below this must update"
            />
            <TextField
              label="Update link (APK or store page)"
              size="small"
              sx={{ minWidth: 320, flex: 1 }}
              value={policy.updateUrl}
              onChange={(event) => setPolicy({ ...policy, updateUrl: event.target.value.trim() })}
              helperText="Shown on the app's update screen"
            />
            <TextField
              label="New installs per network / hour"
              type="number"
              size="small"
              value={policy.maxNewInstallsPerIpHour}
              onChange={(event) => setPolicy({ ...policy, maxNewInstallsPerIpHour: Math.max(1, Number(event.target.value) || 1) })}
            />
          </Box>
          <Button
            sx={{ mt: 1.5 }}
            variant="contained"
            disabled={Boolean(busy)}
            onClick={() =>
              run("policy", () => api("/admin/releases/policy", { method: "PUT", body: JSON.stringify(policy) }), "Update policy saved")
            }
          >
            {busy === "policy" ? "Saving…" : "Save policy"}
          </Button>
        </Card>
      )}

      {list.data && !releases.length ? (
        <Alert severity="info">
          No releases yet. Create one from backend/ with <code>npm run release:create</code> (see ArivuVazhi_Complete_Documentation/docs/02-technical/RELEASE-KEYS.md).
        </Alert>
      ) : null}

      {releases.length ? (
        <Card sx={{ overflowX: "auto" }}>
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>Release</TableCell>
                <TableCell>Build</TableCell>
                <TableCell>Channel</TableCell>
                <TableCell>Key</TableCell>
                <TableCell>Status</TableCell>
                <TableCell>Installs</TableCell>
                <TableCell>Activations</TableCell>
                <TableCell>Last activation</TableCell>
                <TableCell>Change status</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {releases.map((release) => (
                <TableRow key={release.id} hover>
                  <TableCell>
                    <Button size="small" onClick={() => openDetail(release.id)} sx={{ textTransform: "none", fontWeight: 700 }}>
                      {release.releaseIdentity}
                    </Button>
                  </TableCell>
                  <TableCell>
                    {release.buildNumber}
                    {release.belowMinimum ? <Chip size="small" color="warning" label="below minimum" sx={{ ml: 1 }} /> : null}
                  </TableCell>
                  <TableCell>{release.releaseChannel}</TableCell>
                  <TableCell>{release.keyVersion}</TableCell>
                  <TableCell>
                    <Chip size="small" color={STATUS_COLOR[release.status]} label={release.status} />
                  </TableCell>
                  <TableCell>
                    {release.activeInstallations} / {release.installations}
                  </TableCell>
                  <TableCell>{release.activationCount}</TableCell>
                  <TableCell>{when(release.lastActivationAt)}</TableCell>
                  <TableCell>
                    <TextField
                      select
                      size="small"
                      value=""
                      disabled={Boolean(busy)}
                      onChange={(event) => setStatus(release, event.target.value as Release["status"])}
                      SelectProps={{ displayEmpty: true }}
                      sx={{ minWidth: 140 }}
                    >
                      <MenuItem value="" disabled>
                        Set to…
                      </MenuItem>
                      {(["active", "deprecated", "revoked", "archived"] as const)
                        .filter((status) => status !== release.status)
                        .map((status) => (
                          <MenuItem key={status} value={status}>
                            {status}
                          </MenuItem>
                        ))}
                    </TextField>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      ) : null}

      <Dialog open={Boolean(openId)} onClose={() => setOpenId("")} maxWidth="md" fullWidth>
        <DialogTitle>{detail?.release.releaseIdentity || "Release"}</DialogTitle>
        <DialogContent>
          {!detail ? (
            <PageSkeleton rows={3} />
          ) : (
            <Box>
              <Typography color="text.secondary" fontSize={14} sx={{ mb: 2 }}>
                Build {detail.release.buildNumber} · {detail.release.platform} · {detail.release.releaseChannel} · key {detail.release.keyVersion} ·
                created {when(detail.release.createdAt)} · activated {when(detail.release.activatedAt)}
                {detail.release.revokedAt ? ` · revoked ${when(detail.release.revokedAt)}` : ""}
                <br />
                Release id: {detail.release.id}
              </Typography>
              <Typography fontWeight={700} sx={{ mb: 1 }}>Installations (latest 50)</Typography>
              {detail.installations.length ? (
                <Table size="small" sx={{ mb: 2 }}>
                  <TableHead>
                    <TableRow>
                      <TableCell>Installation</TableCell>
                      <TableCell>Student</TableCell>
                      <TableCell>Activations</TableCell>
                      <TableCell>Last seen</TableCell>
                      <TableCell />
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {detail.installations.map((item) => (
                      <TableRow key={item.id}>
                        <TableCell sx={{ fontFamily: "monospace", fontSize: 12 }}>{item.id.slice(0, 8)}…</TableCell>
                        <TableCell sx={{ fontFamily: "monospace", fontSize: 12 }}>{item.userId ? `${item.userId.slice(0, 8)}…` : "not signed in"}</TableCell>
                        <TableCell>{item.activationCount}</TableCell>
                        <TableCell>{when(item.lastSeenAt)}</TableCell>
                        <TableCell align="right">
                          {item.revokedAt ? (
                            <Chip size="small" label="signed out" />
                          ) : (
                            <Button
                              size="small"
                              color="error"
                              disabled={Boolean(busy)}
                              onClick={() => {
                                if (!window.confirm("Sign out this installation? The student must activate and log in again.")) return;
                                run(
                                  item.id,
                                  () => api(`/admin/releases/installations/${item.id}/revoke`, { method: "POST", body: JSON.stringify({ reason: "Revoked by admin" }) }),
                                  "Installation signed out",
                                );
                              }}
                            >
                              Sign out
                            </Button>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              ) : (
                <Typography color="text.secondary" sx={{ mb: 2 }}>No installations yet.</Typography>
              )}
              <Typography fontWeight={700} sx={{ mb: 1 }}>History</Typography>
              {detail.history.map((item) => (
                <Typography key={item.id} fontSize={13} color="text.secondary">
                  {when(item.createdAt)} · {item.action.replace(/_/g, " ")}
                  {item.meta && (item.meta.from || item.meta.to) ? ` · ${String(item.meta.from || "")} → ${String(item.meta.to || "")}` : ""}
                  {item.meta?.installationId ? ` · installation ${String(item.meta.installationId).slice(0, 8)}…` : ""}
                </Typography>
              ))}
            </Box>
          )}
        </DialogContent>
      </Dialog>
    </Box>
  );
}
