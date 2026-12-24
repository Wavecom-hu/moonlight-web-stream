// Wavecom Play, 2026-12-21, GPL-3.0-or-later
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import webpack from "webpack";
import HtmlWebpackPlugin from 'html-webpack-plugin';
import CopyPlugin from "copy-webpack-plugin";

// In Node.js versions prior to native support for import.meta.dirname,
// derive __dirname from import.meta.url.
// (Node 20.11+ supports import.meta.dirname and import.meta.filename.)
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function getSourceUrl(mode) {
    const value = process.env.WAVECOM_SOURCE_URL?.trim();
    if (!value && mode === "development") {
        return "https://github.com/Wavecom-hu/moonlight-web-stream";
    }

    const url = value && URL.parse(value);
    if (!url || url.protocol !== "https:" || url.username || url.password) {
        throw new Error("A WAVECOM_SOURCE_URL megadása kötelező. Nyilvános HTTPS-címet adj meg.");
    }
    // A nyilvános fork rögzített címkéjének teljes forrásarchívuma.
    const archive = /^\/[^/]+\/[^/]+\/archive\/refs\/tags\/([\w][\w.+-]*)\.(?:tar\.gz|zip)$/.exec(url.pathname);
    if (mode !== "development" && (!archive || archive[1] === "latest" || url.search || url.hash)) {
        throw new Error("A WAVECOM_SOURCE_URL a kiadás címkézett forrásarchívumára mutasson (archive/refs/tags/<címke>.tar.gz vagy .zip).");
    }
    return url.href;
}

export default (_env, argv = {}) => ({
    entry: {
        // TODO: also include i18n
        common: ["./web/styles/index.ts"],
        index: "./web/index.ts",
        stream: "./web/stream.ts",
        admin: "./web/admin.ts"
    },
    module: {
        rules: [
            { test: /[\\/]LICENSE$/, type: "asset/source" },
            {
                test: /\.tsx?$/,
                use: "ts-loader",
                exclude: /node_modules/,
            },
            {
                test: /\.css$/i,
                use: [
                    {
                        loader: 'style-loader',
                        options: {
                            injectType: 'lazyStyleTag'
                        }
                    },
                    'css-loader'
                ]
            },
            {
                test: /\.(png|svg|jpg|jpeg|gif)$/i,
                type: 'asset/resource',
            },
            {
                test: /\.(wasm)$/i,
                type: 'asset/resource',
            },
        ],
    },
    plugins: [
        new webpack.DefinePlugin({ WAVECOM_SOURCE_URL: JSON.stringify(getSourceUrl(argv.mode)) }),
        new HtmlWebpackPlugin({
            filename: 'index.html',
            template: './web/index.html',
            chunks: ['index'],
            scriptLoading: 'blocking',
            favicon: "./web/resources/moonlight.svg"
        }),
        new HtmlWebpackPlugin({
            filename: 'stream.html',
            template: './web/stream.html',
            // The first frame must be styled before stream.js arrives.
            templateParameters: { playerStyle: readFileSync(path.join(__dirname, "web/wavecom/player.css"), "utf8") },
            chunks: ['stream'],
            scriptLoading: 'blocking'
        }),
        new HtmlWebpackPlugin({
            filename: 'admin.html',
            template: './web/admin.html',
            chunks: ['admin'],
            scriptLoading: 'blocking',
            favicon: "./web/resources/moonlight.svg"
        }),
        new CopyPlugin({
            patterns: [
                {
                    from: "./web/manifest.json",
                    to: "manifest.json"
                },
            ],
        }),
    ],
    resolve: {
        extensions: [".ts", ".js"]
    },
    output: {
        filename: "[name].js",
        path: path.resolve(__dirname, "dist"),
        clean: true
    },
    externals: {
        "./config.js": "window.__CONFIG_JS__",
        "../../libopenh264/decoder.js": "window.__OPENH264_DECODER__",
    }
});
