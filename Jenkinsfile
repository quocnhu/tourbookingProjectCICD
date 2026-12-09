pipeline {
  agent any

  environment {
    // GitHub source. The actual SCM checkout is configured on the Jenkins job
    // by booking-infra/scripts/create-jenkins-job.sh from booking-infra/.env.
    // Keep this value in sync with GITHUB_REPO_URL there.
    GITHUB_REPO_URL = 'https://github.com/quocnhu/tourbookingProjectCICD.git'
    GITHUB_BRANCH = 'main'

    // Docker Hub
    DOCKERHUB_USER = 'nquocnhu95it'
    DOCKERHUB_BACKEND_REPO = 'booking-backend'
    DOCKERHUB_FRONTEND_REPO = 'booking-frontend'

    // Optional: create a Jenkins Secret text credential with this ID,
    // then uncomment the line below to use it for pushes and tag cleanup.
    // DOCKERHUB_CREDENTIAL_ID = 'dockerhub-token'
    // DOCKERHUB_TOKEN = credentials('dockerhub-token')
  }

  options {
    timestamps()
    buildDiscarder(logRotator(numToKeepStr: '20'))
    disableConcurrentBuilds()
    timeout(time: 45, unit: 'MINUTES')
  }

  stages {
    stage('Configure webhook') {
      steps {
        script {
          def hookToken = sh(
            returnStdout: true,
            script: 'printf %s "$BOOKING_WEBHOOK_TOKEN"'
          ).trim()

          if (!hookToken) {
            error('BOOKING_WEBHOOK_TOKEN is not available to Jenkins')
          }

          properties([
            pipelineTriggers([
              [
                $class: 'GenericTrigger',
                genericVariables: [
                  [key: 'ref', value: '$.ref']
                ],
                token: hookToken,
                tokenCredentialId: '',
                causeString: 'Triggered by GitHub push',
                printContributedVariables: true,
                printPostContent: false,
                silentResponse: false,
                regexpFilterText: '$ref',
                regexpFilterExpression: 'refs/heads/main'
              ]
            ])
          ])
        }
      }
    }

    stage('Checkout') {
      steps {
        cleanWs()
        checkout scm
      }
    }

    stage('Build images') {
      steps {
        sh './booking-infra/scripts/ci/build.sh'
      }
    }

    stage('Push images') {
      steps {
        sh './booking-infra/scripts/ci/push.sh'
      }
    }

    stage('Sync app deployment') {
      steps {
        sh './booking-infra/scripts/ci/sync-app.sh'
      }
    }

    stage('Migrate database') {
      steps {
        sh './booking-infra/scripts/ci/migrate.sh'
      }
    }

    stage('Deploy app') {
      steps {
        sh './booking-infra/scripts/ci/deploy.sh'
      }
    }

    stage('Smoke test') {
      steps {
        sh './booking-infra/scripts/ci/smoke-test.sh'
      }
    }

    stage('Retain image versions') {
      steps {
        sh './booking-infra/scripts/ci/retention.sh'
      }
    }
  }

  post {
    always {
      echo "booking-ci #${env.BUILD_NUMBER} finished: ${currentBuild.currentResult}"
    }
    failure {
      echo 'Pipeline failed. The previous app containers remain running unless the deploy stage completed.'
    }
  }
}
