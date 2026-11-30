import type { DiffusionImage } from './config';

export function createLiveGrid(container: HTMLElement, prompts: { text: string }[]) {
    const tiles = prompts.map((prompt, index) => {
        const tile = document.createElement('figure');
        tile.className = 'diffusion-tile';
        tile.dataset.state = 'queued';
        tile.tabIndex = 0;
        tile.title = prompt.text;
        const text = document.createElement('div');
        text.className = 'diffusion-pending-prompt';
        text.textContent = prompt.text;
        const spinner = document.createElement('span');
        spinner.className = 'spinner';
        spinner.hidden = true;
        spinner.setAttribute('aria-hidden', 'true');
        const caption = document.createElement('figcaption');
        caption.id = `diffusion-live-prompt-${index}`;
        caption.textContent = prompt.text;
        caption.setAttribute('role', 'tooltip');
        tile.setAttribute('aria-describedby', caption.id);
        tile.addEventListener('click', () => tile.focus());
        tile.append(text, spinner, caption);
        return { tile, text, spinner, caption };
    });
    container.replaceChildren(...tiles.map(({ tile }) => tile));
    return {
        start(index: number) {
            const { tile, spinner } = tiles[index];
            tile.dataset.state = 'generating';
            tile.setAttribute('aria-busy', 'true');
            spinner.hidden = false;
        },
        complete(generated: DiffusionImage, index: number) {
            const { tile, text, spinner, caption } = tiles[index];
            const image = document.createElement('img');
            image.src = generated.image;
            image.alt = `Image ${index + 1}: ${generated.prompt}`;
            image.width = generated.previewWidth;
            image.height = generated.previewHeight;
            text.remove();
            spinner.hidden = true;
            tile.insertBefore(image, caption);
            tile.dataset.state = 'complete';
            tile.setAttribute('aria-busy', 'false');
        },
    };
}
