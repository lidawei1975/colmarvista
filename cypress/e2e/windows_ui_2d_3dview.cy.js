function createSyntheticFt2Buffer({ nDirect = 16, nIndirect = 16, directReal = true, indirectReal = true } = {}) {
    const headerFloats = 512;
    const parts = (directReal ? 1 : 2) * (indirectReal ? 1 : 2);
    const headerIndirect = (!directReal && !indirectReal) ? nIndirect * 2 : nIndirect;
    const totalFloats = headerFloats + nDirect * nIndirect * parts;
    const buffer = new ArrayBuffer(totalFloats * 4);
    const view = new Float32Array(buffer);

    view[219] = headerIndirect;
    view[99] = nDirect;
    view[221] = 0; // tp = 0 (not transposed)
    view[55] = indirectReal ? 1 : 0; // FDF1QUADFLAG (dim 1 = indirect)
    view[56] = directReal ? 1 : 0;   // FDF2QUADFLAG (dim 2 = direct)
    view[24] = 2;  // direct_ndx = 2
    view[25] = 1;  // indirect_ndx = 1

    view[229] = 1000;
    view[100] = 1000;
    view[218] = 60;
    view[119] = 600;
    view[249] = 6000;
    view[101] = 2000;

    const cx = (nDirect - 1) / 2;
    const cy = (nIndirect - 1) / 2;
    let offset = headerFloats;
    for (let y = 0; y < nIndirect; y++) {
        for (let x = 0; x < nDirect; x++) {
            const dx = x - cx;
            const dy = y - cy;
            const peak = 1000 * Math.exp(-(dx * dx + dy * dy) / 6);
            const baseline = ((x + y) % 2 === 0 ? 1 : -1) * 0.5;
            view[offset + x] = peak + baseline;
        }
        offset += nDirect * parts;
    }

    return Cypress.Buffer.from(new Uint8Array(buffer));
}

describe('index_2d_3dview Windows UI', () => {
    it('loads in Windows UI without auto-popup, renders real and complex .ft2 files, replaces previous plot, and preserves state across UI mode switches', () => {
        cy.visit('/index_2d_3dview.html');

        cy.get('html').should('have.class', 'windows-ui-2d3d');
        cy.get('#app-topbar-2d3d').should('be.visible');
        cy.get('#controls_panel').should('be.visible');
        cy.get('#statusbar-2d3d').should('be.visible');
        cy.get('#file_area').should('not.be.visible');

        // Collapse and expand docked sidebar
        cy.get('#button_toggle_sidebar').click();
        cy.get('html').should('have.class', 'windows-controls-collapsed');
        cy.get('#button_toggle_sidebar').click();
        cy.get('html').should('not.have.class', 'windows-controls-collapsed');

        // Hide and show sidebar via ribbon command
        cy.get('[data-2d3d-command="controls"]').click();
        cy.get('#controls_panel').should('not.be.visible');
        cy.get('[data-2d3d-command="controls"]').click();
        cy.get('#controls_panel').should('be.visible');

        // Open Load FT2 modal via ribbon button, upload real .ft2, and process
        cy.get('[data-2d3d-command="load-ft2"]').click();
        cy.get('#file_area').should('be.visible');

        cy.get('#userfile').selectFile({
            contents: createSyntheticFt2Buffer(),
            fileName: 'synthetic_real.ft2',
            mimeType: 'application/octet-stream'
        });

        cy.get('#button_ft2_process').click();

        cy.window().its('main_plot', { timeout: 20000 }).should('not.be.null');
        cy.get('#file_area').should('not.be.visible');
        cy.get('#statusbar-message').should('contain', '3D plot ready');

        // Load a second .ft2 containing imaginary data and verify old plot is closed/replaced
        cy.window().then(win => {
            win.__firstPlotRef = win.main_plot;
        });
        cy.get('[data-2d3d-command="load-ft2"]').click();
        cy.get('#userfile').selectFile({
            contents: createSyntheticFt2Buffer({ directReal: false, indirectReal: false }),
            fileName: 'synthetic_complex.ft2',
            mimeType: 'application/octet-stream'
        });
        cy.get('#button_ft2_process').click();

        cy.window({ timeout: 20000 }).should(win => {
            expect(win.main_plot).to.not.equal(null);
            expect(win.main_plot).to.not.equal(win.__firstPlotRef);
        });
        cy.get('#file_area').should('not.be.visible');

        // Slider adjustments update both live readout and WebGL plot state
        cy.get('#rotation_x').invoke('val', -30).trigger('input');
        cy.get('.control-value[data-value-for="rotation_x"]').should('contain', '-30');
        cy.window().its('main_plot.rotation_x').should('equal', -30);

        // Reset view restores default tilt
        cy.get('[data-2d3d-command="reset-view"]').click();
        cy.get('#rotation_x').should('have.value', '-45');
        cy.get('.control-value[data-value-for="rotation_x"]').should('contain', '-45');
        cy.window().its('main_plot.rotation_x').should('equal', -45);

        // Switch to Legacy UI and verify plot is preserved and legacy controls appear
        cy.window().then(win => {
            win.__testPlotRef = win.main_plot;
        });
        cy.get('#ui-mode-toggle-2d3d').uncheck();
        cy.get('html').should('have.class', 'legacy-ui-mode');
        cy.location('search').should('include', 'ui=legacy');
        cy.get('#app-topbar-2d3d').should('not.be.visible');
        cy.get('#navbar-placeholder .navbar').should('be.visible');
        cy.get('#navbar_windows_ui_checkbox').should('not.be.checked').and('not.be.disabled');
        cy.get('#button_download').should('be.visible');
        cy.window().then(win => {
            expect(win.main_plot).to.equal(win.__testPlotRef);
        });

        // Switch back to Windows UI via navbar checkbox
        cy.get('#navbar_windows_ui_checkbox').check();
        cy.get('html').should('have.class', 'windows-ui-2d3d');
        cy.location('search').should('not.include', 'ui=legacy');
        cy.get('#app-topbar-2d3d').should('be.visible');
        cy.window().then(win => {
            expect(win.main_plot).to.equal(win.__testPlotRef);
        });
    });
});
