For files that do not apply to the app, skip these instructions.

For every commit on the main branch, you need to do the following:

- commit changes and push them, you can create separate commits if changes address different parts/features of the app.
- bump the app version in all package.json files (rott, frontend, backend).
- commit and push the version changes.
- create a matching tag and push it. See previous tags for reference.
- write me a summary of the last changes/commits in a markdown format so I can copy and paste it in Github for the new release. See previous release notes for reference.
- update the README.md if these last changes should be stated in it.
- if a release hasn't been published yet but a new tag/version is already created and new changes are ready to be commited and pushed, push them to the unpublished tag. Then, rerun the command below.
- run "npm run dist" to package the app.

For commits in a different branch, ask if I want to merge into the main branch, and only then go ahead with the instructions listed above.
