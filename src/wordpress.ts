import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { unzipSync } from "fflate";

// WordPress releases are cached locally, unpacked, so runs don't depend on wordpress.org.
// They come from the official build mirror on GitHub (github.com/WordPress/WordPress),
// which has a tag for every release.

const VERSION_PATTERN = /^\d+\.\d+(\.\d+)?$/;

export function cacheDir(): string {
    return process.env.REPRO_CACHE ?? join(homedir(), ".cache", "repro-agent");
}

export function isValidVersion(version: string): boolean {
    return VERSION_PATTERN.test(version);
}

// WordPress tags x.y.0 releases as "x.y".
export function normalizeVersion(version: string): string {
    return version.trim().replace(/^(\d+\.\d+)\.0$/, "$1");
}

export function wordpressDir(version: string): string {
    version = normalizeVersion(version);
    if (!isValidVersion(version)) throw new Error(`Not a WordPress version number: ${version}`);
    return join(cacheDir(), "wordpress", version);
}

export function isCached(version: string): boolean {
    return existsSync(join(wordpressDir(version), "wp-includes", "version.php"));
}

export async function ensureWordPress(version: string, log: (message: string) => void = () => {}): Promise<string> {
    version = normalizeVersion(version);
    const dir = wordpressDir(version);
    if (isCached(version)) return dir;

    const zipPath = join(cacheDir(), "zips", `wp-${version}.zip`);
    if (!existsSync(zipPath)) {
        const url = `https://github.com/WordPress/WordPress/archive/refs/tags/${version}.zip`;
        log(`Downloading WordPress ${version} from ${url}`);
        const response = await fetch(url);
        if (!response.ok) {
            throw new Error(
                response.status === 404
                    ? `There is no WordPress ${version} release. Use a released version such as 6.5 or 6.5.2.`
                    : `Could not download WordPress ${version} (HTTP ${response.status}).`,
            );
        }
        mkdirSync(dirname(zipPath), { recursive: true });
        writeFileSync(zipPath, Buffer.from(await response.arrayBuffer()));
    }

    log(`Unpacking WordPress ${version}`);
    const files = unzipSync(readFileSync(zipPath));
    const staging = `${dir}.partial`;
    rmSync(staging, { recursive: true, force: true });
    for (const [name, data] of Object.entries(files)) {
        // GitHub archives put everything under "WordPress-<version>/".
        const relative = name.split("/").slice(1).join("/");
        if (!relative || name.endsWith("/")) continue;
        const target = join(staging, relative);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, data);
    }

    const versionFile = readFileSync(join(staging, "wp-includes", "version.php"), "utf8");
    if (!versionFile.includes(`$wp_version = '${version}';`)) {
        const found = /\$wp_version = '([^']+)'/.exec(versionFile)?.[1] ?? "unknown";
        rmSync(staging, { recursive: true, force: true });
        rmSync(zipPath, { force: true });
        throw new Error(`There is no final WordPress ${version} release (the tag contains ${found}). Use a released version such as 6.5 or 6.5.2.`);
    }
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dirname(dir), { recursive: true });
    renameSync(staging, dir);
    return dir;
}
