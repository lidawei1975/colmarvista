describe('Independent 1D spectrum views', () => {
    it('shares settings and preserves the real spectrum while switching views', () => {
        cy.visit('/index_1d.html');
        cy.get('#acquisition_file').selectFile('cypress/fixtures/test_data_1d_jdx/Ethyl.jdx', { force: true });
        cy.get('#button_fid_process').click({ force: true });
        cy.get('#spectrum-0', { timeout: 60000 }).should('exist');
        cy.get('#button_auto_pc', { timeout: 60000 }).should('be.enabled');

        cy.window().should(win => expect(win.colmar1dIsIdle()).to.equal(true));
        cy.window().then(win => {
            win.testSpectrum = win.all_spectra[0];
            win.testBuffer = win.all_spectra[0].raw_data.buffer;
            win.testPlot = win.main_plot;
            expect(win.colmar1dSwitchUiMode(true)).to.equal(true);
        });
        cy.get('#windows-1d-spectra-list > li').should('have.length', 1);
        cy.get('#windows-1d-spectra-list .windows-1d-details-button').click();
        cy.get('#spectra_list_ol').find('#spectrum-0').should('exist');
        cy.get('#windows-1d-spectrum-dialog-content').find('#scale1-0').should('not.exist');
        cy.contains('#windows-1d-spectrum-dialog-content label', 'Scale').find('input').clear().type('12');
        cy.contains('#windows-1d-spectrum-dialog-content label', 'Line width').find('input').clear().type('3').blur();
        cy.get('#scale1-0').should('have.value', '12');
        cy.get('#line_width-0').should('have.value', '3');

        cy.window().then(win => {
            expect(win.colmar1dSwitchUiMode(false)).to.equal(true);
            expect(win.all_spectra[0]).to.equal(win.testSpectrum);
            expect(win.all_spectra[0].raw_data.buffer).to.equal(win.testBuffer);
            expect(win.main_plot).to.equal(win.testPlot);
        });
        cy.get('#scale1-0').clear().type('15');
        cy.window().then(win => expect(win.colmar1dSwitchUiMode(true)).to.equal(true));
        cy.get('#windows-1d-spectra-list .windows-1d-details-button').click();
        cy.contains('#windows-1d-spectrum-dialog-content label', 'Scale').find('input').should('have.value', '15');
        cy.get('#windows-1d-spectrum-dialog .one-d-close').click();
        cy.get('#windows-1d-spectra-list .windows-1d-visibility-toggle').click();
        cy.window().its('all_spectra.0.visible').should('equal', false);
        cy.get('#windows-1d-spectra-list .windows-1d-visibility-toggle').click();
        cy.window().its('all_spectra.0.visible').should('equal', true);
    });
});