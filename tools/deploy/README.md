# Deploying

The demo is published at **https://server2.company-named.com/demos/2026/12/bistro/**.

```powershell
./tools/deploy/deploy.ps1              # build, then upload what changed
./tools/deploy/deploy.ps1 -SkipBuild   # upload dist/ and public/content/ as they are
./tools/deploy/deploy.ps1 -DryRun      # list what would change, touch nothing
```

Needs PuTTY's `plink` with the server's key loaded in **Pageant** (it logs in as `root`; the host key is pinned in
the script), and the baked content in `public/content/` (README: Pipeline). The script builds with
`BISTRO_COPY_PUBLIC=0`, so the 2 GB of content stays out of `dist/`, then compares each file's path, size and
modification time with the host's copy, sends the new and changed ones as a tar stream through plink and deletes on
the host what is gone here. Nothing on the server restarts or reloads.

The script is the ancient-temple demo's (`meep3-ue-achient-temple-environment/tools/deploy/`) with this demo's name
and build switch. The host and its setup (the `demos` nginx container that sets the cross-origin isolation headers
WebGPU and SharedArrayBuffer need, the public proxy's `/demos/` block, the `/srv/demos/<yyyy>/<MM>/<name>/` layout)
are described in that repository's `tools/deploy/README.md`; adding this demo changed nothing on the server. Keep the
stamp (`-Stamp`, default `2026/12`) on redeploys so the URL stays put.
