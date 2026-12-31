# Publishing

How to put an update on a static host. For the fields of `publishUpdate()`, see the [README](../README.md#publishupdate).

## Before you publish

- Increase the version. Installed launchers without a `revision` ignore an equal number.
- Put a `qmldir` in each folder of the app with QML types, also in the root folder. Qt cannot list a folder over HTTP.
- Use names with letters, digits, `_`, `-` and `.`, that start with a letter or a digit. The publisher rejects others, because GitHub Pages leaves some of them out.
- Keep secrets out of the files. Everyone can read them.

## GitHub Pages

This workflow keeps the published files in a `gh-pages` branch, so older revisions stay.

1. Create the branch once. The `.nojekyll` file makes GitHub serve the files as they are.

   ```sh
   git switch --orphan gh-pages
   touch .nojekyll
   git add .nojekyll
   git commit -m "Start the update site"
   git push -u origin gh-pages
   ```

2. In the settings of the repository, open **Pages** and deploy from the `gh-pages` branch.
3. Add `.github/workflows/publish.yml` to the main branch:

   ```yaml
   name: Publish
   on:
     push:
       tags: ["v*"]
   permissions:
     contents: write
   concurrency: publish
   jobs:
     publish:
       runs-on: ubuntu-latest
       steps:
         - uses: actions/checkout@v7
         - uses: actions/checkout@v7
           with:
             ref: gh-pages
             path: site
         - uses: oven-sh/setup-bun@v2
           with:
             bun-version: 1.4.5
         - run: bun ci --ignore-scripts
         - run: bun run build
         - run: >
             bunx qml-ota publish
             --id org.example.clock
             --version "${GITHUB_REF_NAME#v}"
             --entry Root.qml
             --source app
             --channel site/org.example.clock/1
         - working-directory: site
           run: |
             git config user.name "github-actions[bot]"
             git config user.email "github-actions[bot]@users.noreply.github.com"
             git add .
             git diff --cached --quiet || git commit -m "Publish $GITHUB_REF_NAME"
             git push
   ```

   `bun run build` stands for the build of your app, which writes the `app` folder.

4. Set the `channel` of the launcher to `https://<owner>.github.io/<repository>/org.example.clock/1/`.

GitHub Pages sends `Cache-Control: max-age=600` for every file, and you cannot change it. The launcher still gets a new `current.json`, because each check has a different query and Pages caches each query apart.

This workflow uploads `current.json` together with the files. Run `qml-ota check` when the deployment ends. To check before launchers see the update, push the folder of the revision first, as in the next section.

## Other static hosts

1. Copy the folder of the new revision to the host.
2. Compare what the host serves with what you published:

   ```sh
   bunx qml-ota check --channel site/org.example.clock/1 --address https://updates.example.org/org.example.clock/1/
   ```

3. Copy `current.json`. From this moment, launchers open the new version.

In this order, no launcher can open an update that is damaged or not complete.

The host must do this:

- Answer with status 404 for a file that does not exist. Some hosts send an HTML page with status 200. The launcher rejects such a page as `current.json`, but Qt can try to read it as a `qmldir`.
- Serve the files without a sign-in.
- Send no redirect to another host. Qt follows it, and code from that host then runs in your app.

These cache headers fit the two kinds of files:

| Path | Header |
| --- | --- |
| `current.json` | `Cache-Control: no-cache` |
| `<revision>/*` | `Cache-Control: public, max-age=31536000, immutable` |

## Old revisions

The publisher never removes a revision. A running app can still load files from an old one, so keep each revision for at least some days after you replace it. If your host keeps only the newest one, the app must load all its pages at the start.

## Go back to an older version

A launcher chooses again at each start, so it follows `current.json` in both directions. It does not open a version that is lower than the installed one.

- To go back to an earlier update, publish the files and the version of that update again. The same files give the same revision, so only `current.json` changes.
- To send every launcher to its installed version, remove `current.json`.

## Files in Git

Git can change line endings when it checks out a branch on Windows. The content of a published revision then changes, and the publisher refuses to publish it again. If you publish from a Windows computer, put this `.gitattributes` in the branch with the published files:

```
* -text
```

## Trust

The launcher trusts the host. HTTPS proves which host answers, and there is no other signature. Everyone who can write to the channel can run code with the permissions of your app and read its saved values. Limit who can push to the published branch, and use a host name that you control.
