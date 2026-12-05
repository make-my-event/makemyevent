import form from "../../new/org.module.css";

/** Shaped like Profile: the form card and the preview card. */
export default function Loading() {
	return (
		<div className={form.layout} aria-busy="true">
			<span className={form.srOnly}>Loading</span>
			<div className={`${form.card} ${form.form}`}>
				{[0, 1, 2, 3].map((row) => (
					<div key={row} className={form.field}>
						<span className={form.boneLabel} />
						<span className={form.boneField} />
					</div>
				))}
			</div>
			<div className={form.aside}>
				<p className={form.previewLabel}>Preview</p>
				<div className={`${form.card} ${form.preview}`}>
					<div className={form.previewTop}>
						<span className={form.boneMark} />
						<span className={form.boneLabel} />
					</div>
					<span className={form.boneField} />
				</div>
			</div>
		</div>
	);
}
