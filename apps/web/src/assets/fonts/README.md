# Fonts

The site's and the certificates' typefaces, kept here so a build never
downloads them. Each file is the Latin subset Google Fonts serves for one
weight, as `next/font/google` used to fetch at build time; loaded with
`next/font/local` in `app/layout.tsx` and `lib/certificate-fonts.ts`.

All are under the SIL Open Font License 1.1; each family's licence sits
beside its files (`ibm-plex-OFL.txt` covers Plex Sans, Serif and Mono).

To add a weight, take the `latin` block's `.woff2` from
`https://fonts.googleapis.com/css2?family=<Family>:wght@<weight>` requested
with a current Chrome user agent.
