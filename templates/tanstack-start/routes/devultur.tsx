import { UploadZone } from "@devultur/react";
import "@devultur/react/styles.css";
import { useState } from "react";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/devultur")({ component: DevulturExample });

async function getUploadUrl(file: File, { signal }: { signal: AbortSignal }) {
	const response = await fetch("/api/media/upload", {
		method: "POST",
		signal,
		headers: { "Content-Type": "application/json" },
		// The browser doesn't know the type of every file.
		body: JSON.stringify({ filename: file.name, type: file.type || "application/octet-stream" }),
	});
	if (!response.ok) throw new Error("This file can't be uploaded");
	return response.json();
}

/** An example to try your project. Delete it when you have your own page. */
function DevulturExample() {
	const [uploadedKeys, setUploadedKeys] = useState<string[]>([]);

	return (
		<main style={{ maxWidth: 560, margin: "4rem auto", padding: "0 1rem" }}>
			<h1>Upload a file to Devultur</h1>
			<UploadZone
				getUploadUrl={getUploadUrl}
				onComplete={({ target: { key } }) => {
					if (key) setUploadedKeys((keys) => [...keys, key]);
				}}
			/>
			{uploadedKeys.map((key) => (
				<p key={key}>
					Stored as <code>{key}</code>
				</p>
			))}
		</main>
	);
}
