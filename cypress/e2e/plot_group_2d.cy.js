describe('2D plot group', () => {
    it('broadcasts the Windows main plot view after mouse-wheel zoom', () => {
        const spectrum = [
            '# F1LEFT = 100.0 ppm. F1RIGHT = 0.0 ppm.',
            '# F2LEFT = 10.0 ppm. F2RIGHT = 0.0 ppm.',
            '# NROWS = 4',
            '# NCOLS = 4',
            ...Array.from({ length: 4 }, (_, row) => `# row = ${row}\n100\n200\n300\n400`)
        ].join('\n');

        cy.visit('/index_windows_ui.html');
        cy.get('#app-view-root').should('have.attr', 'data-app-ready', 'true');
        cy.get('#userfile').selectFile({
            contents: Cypress.Buffer.from(spectrum),
            fileName: 'spectrum.txt',
            mimeType: 'text/plain'
        }, { force: true });
        cy.get('#spectrum-0').should('exist');

        cy.window().then(win => {
            const plot = win.main_plot;
            const svg = win.document.getElementById('visualization');
            const bounds = svg.getBoundingClientRect();
            const previousX = [...plot.xscale];
            const received = cy.stub().as('received');
            const peer = new win.BroadcastChannel('plot_ppm_region');
            peer.onmessage = event => {
                received(event.data);
                peer.close();
            };

            svg.dispatchEvent(new win.WheelEvent('wheel', {
                clientX: bounds.left + plot.WIDTH / 2,
                clientY: bounds.top + plot.HEIGHT - plot.MARGINS.bottom / 2,
                deltaY: -100,
                cancelable: true
            }));

            expect(plot.xscale).to.not.deep.equal(previousX);
            cy.get('@received').should('have.been.calledWith', {
                type: '2d_zoom',
                peak_group: '1',
                xscale: [...plot.xscale],
                yscale: [...plot.yscale]
            });
        });
    });
});
